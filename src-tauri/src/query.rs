use crate::model::{parse_json, Format, Result};
use memchr::memmem;
use serde::Serialize;
use serde_json_path::JsonPath;
use similar::{ChangeTag, DiffTag, TextDiff};
use std::{
    ops::Range,
    sync::{atomic::AtomicBool, Arc},
};

pub fn escapes(input: &str) -> String {
    let mut output = String::new();
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\\' {
            output.push(c);
            continue;
        }
        let decoded = match chars.peek() {
            Some('n') => '\n',
            Some('r') => '\r',
            Some('t') => '\t',
            Some('\\') => '\\',
            _ => {
                output.push(c);
                continue;
            }
        };
        chars.next();
        output.push(decoded);
    }
    output
}

#[derive(Serialize)]
pub struct Hit {
    from: usize,
    to: usize,
    context: String,
}

const SEARCH_PAGE: usize = 128;

enum Matches {
    Text {
        needle: String,
        checkpoints: Vec<(usize, usize)>,
    },
    Structured(Vec<(Range<usize>, Option<String>)>),
}

pub struct SearchIndex {
    source: Arc<str>,
    matches: Matches,
    pub count: usize,
}

impl SearchIndex {
    pub fn page(&self, start: usize) -> Vec<Hit> {
        if start >= self.count {
            return Vec::new();
        }
        let source = &self.source;
        type Ranges<'a> = Box<dyn Iterator<Item = (Range<usize>, Option<&'a str>)> + 'a>;
        let (ranges, mut last_byte, mut last_offset): (Ranges<'_>, usize, usize) =
            match &self.matches {
                Matches::Text {
                    needle,
                    checkpoints,
                } => {
                    let (byte, offset) = checkpoints[start / SEARCH_PAGE];
                    let iterator = memmem::find_iter(&source.as_bytes()[byte..], needle.as_bytes())
                        .skip(start % SEARCH_PAGE)
                        .take(SEARCH_PAGE)
                        .map(move |i| (byte + i..byte + i + needle.len(), None));
                    (Box::new(iterator), byte, offset)
                }
                Matches::Structured(ranges) => {
                    let byte = ranges[start].0.start;
                    (
                        Box::new(
                            ranges[start..]
                                .iter()
                                .take(SEARCH_PAGE)
                                .map(|(range, label)| (range.clone(), label.as_deref())),
                        ),
                        byte,
                        source[..byte].encode_utf16().count(),
                    )
                }
            };
        ranges
            .map(|(range, label)| {
                let from = last_offset + source[last_byte..range.start].encode_utf16().count();
                last_byte = range.start;
                last_offset = from;
                let to = from + source[range.clone()].encode_utf16().count();
                let context = label.map(str::to_owned).unwrap_or_else(|| {
                    let start = source.ceil_char_boundary(range.start.saturating_sub(24));
                    let end = source.floor_char_boundary(
                        (range.start + 240).min(range.end + 24).min(source.len()),
                    );
                    source[start..end].to_owned()
                });
                Hit { from, to, context }
            })
            .collect()
    }
}

pub fn search(
    source: Arc<str>,
    format: Format,
    mode: &str,
    pattern: &str,
    cancel: &AtomicBool,
) -> Result<SearchIndex> {
    if mode == "Text" {
        let needle = escapes(pattern);
        let mut checkpoints = Vec::new();
        let mut count = 0;
        let mut previous = 0;
        let mut offset = 0;
        if !needle.is_empty() {
            for byte in memmem::find_iter(source.as_bytes(), needle.as_bytes()) {
                if count % SEARCH_PAGE == 0 {
                    crate::model::check(cancel)?;
                    offset += source[previous..byte].encode_utf16().count();
                    previous = byte;
                    checkpoints.push((byte, offset));
                }
                count += 1;
            }
        }
        return Ok(SearchIndex {
            source,
            count,
            matches: Matches::Text {
                needle,
                checkpoints,
            },
        });
    }
    let mut ranges = Vec::new();
    if mode == "JSONPath" {
        let path = JsonPath::parse(pattern).map_err(|e| e.to_string())?;
        let mut offset = 0;
        let lines = if format == Format::Jsonl {
            Box::new(source.split_inclusive('\n')) as Box<dyn Iterator<Item = &str>>
        } else {
            Box::new(std::iter::once(source.as_ref()))
        };
        for part in lines {
            crate::model::check(cancel)?;
            if !part.trim().is_empty() {
                let value = parse_json(part, format)?;
                let spans = crate::spans::json_spans(part, format)?;
                for located in path.query_located(&value).all() {
                    let pointer = located.location().to_json_pointer();
                    let range = spans
                        .get(&pointer)
                        .cloned()
                        .unwrap_or(0..part.trim_end().len());
                    ranges.push((
                        offset + range.start..offset + range.end,
                        Some(located.location().to_string()),
                    ));
                }
            }
            offset += part.len();
        }
    } else if mode == "XPath" && format == Format::Xml {
        let package =
            sxd_document::parser::parse(&source).map_err(|e| format!("XML query input: {e:?}"))?;
        let document = package.as_document();
        let factory = sxd_xpath::Factory::new();
        let xpath = factory
            .build(pattern)
            .map_err(|e| e.to_string())?
            .ok_or("Empty XPath expression")?;
        let mut context = sxd_xpath::Context::new();
        if let Some(root) = document
            .root()
            .children()
            .into_iter()
            .find_map(|child| child.element())
        {
            for namespace in root.namespaces_in_scope() {
                context.set_namespace(namespace.prefix(), namespace.uri());
            }
        }
        let value = xpath
            .evaluate(&context, document.root())
            .map_err(|e| e.to_string())?;
        match value {
            sxd_xpath::Value::Nodeset(nodes) => {
                let positions = crate::spans::xml_spans(&source);
                for node in nodes.document_order() {
                    let mut current = node;
                    let mut path = Vec::new();
                    while let Some(parent) = current.parent() {
                        let position = parent.children().iter().position(|&child| child == current);
                        if let Some(position) = position {
                            path.push(position);
                        }
                        current = parent;
                    }
                    path.reverse();
                    let range = positions.get(&path).cloned().unwrap_or(0..0);
                    let range = if let Some(attr) = node.attribute() {
                        let name = attr.name().local_part();
                        let tag = &source[range.clone()];
                        tag.find(&format!("{name}=")).map_or(range.clone(), |i| {
                            range.start + i..range.start + i + name.len()
                        })
                    } else {
                        range
                    };
                    ranges.push((range, Some(node.string_value().chars().take(240).collect())));
                }
            }
            value => ranges.push((0..0, Some(value.string()))),
        }
    } else {
        return Err("Search mode is unavailable for this format".into());
    }
    ranges.sort_by_key(|(range, _)| range.start);
    Ok(SearchIndex {
        source,
        count: ranges.len(),
        matches: Matches::Structured(ranges),
    })
}

pub fn replace(
    source: &str,
    pattern: &str,
    replacement: &str,
    selection: Option<[usize; 2]>,
) -> Result<String> {
    let pattern = escapes(pattern);
    let replacement = escapes(replacement);
    if pattern.is_empty() {
        return Err("Enter a search term".into());
    }
    if let Some([from, to]) = selection {
        let mut units = 0;
        let mut start = None;
        for (byte, ch) in source
            .char_indices()
            .chain(std::iter::once((source.len(), '\0')))
        {
            if units == from {
                start = Some(byte);
            }
            if units == to {
                let start = start.ok_or("Invalid selection")?;
                if source[start..byte] != pattern {
                    return Err("Search selection is stale".into());
                }
                let mut output = source.to_owned();
                output.replace_range(start..byte, &replacement);
                return Ok(output);
            }
            units += ch.len_utf16();
        }
        return Err("Invalid selection".into());
    }
    let mut output = String::with_capacity(source.len());
    let mut previous = 0;
    for start in memmem::find_iter(source.as_bytes(), pattern.as_bytes()) {
        output.push_str(&source[previous..start]);
        output.push_str(&replacement);
        previous = start + pattern.len();
    }
    output.push_str(&source[previous..]);
    Ok(output)
}

#[derive(Serialize)]
pub struct DiffPart {
    text: String,
    emphasis: bool,
}

#[derive(Serialize)]
pub struct DiffLine {
    number: usize,
    parts: Vec<DiffPart>,
}

#[derive(Serialize)]
pub struct DiffRow {
    left: Option<DiffLine>,
    right: Option<DiffLine>,
    change: Option<usize>,
    hidden: usize,
}

struct DiffSection {
    full: usize,
    compact: usize,
    left: usize,
    right: usize,
    len: usize,
    changes: Vec<DiffRow>,
}

pub struct Diff {
    left: std::sync::Arc<str>,
    lines: Vec<Range<usize>>,
    sections: Vec<DiffSection>,
    full_len: usize,
    compact_len: usize,
    changes: Vec<(usize, usize)>,
}

impl Diff {
    pub fn len(&self, collapsed: bool) -> usize {
        if collapsed {
            self.compact_len
        } else {
            self.full_len
        }
    }

    pub fn change_count(&self) -> usize {
        self.changes.len()
    }

    pub fn change_at(&self, index: usize, collapsed: bool) -> Result<usize> {
        self.changes
            .get(index)
            .map(|&(full, compact)| if collapsed { compact } else { full })
            .ok_or("Comparison change is out of bounds".into())
    }

    pub fn slice(
        &self,
        collapsed: bool,
        start: usize,
        count: usize,
    ) -> Result<Vec<serde_json::Value>> {
        let start_at = |section: &DiffSection| {
            if collapsed {
                section.compact
            } else {
                section.full
            }
        };
        (start..start.saturating_add(count).min(self.len(collapsed))).map(|row| {
            let index = self.sections.partition_point(|section| start_at(section) <= row);
            let section = self.sections.get(index.saturating_sub(1)).ok_or("Comparison section is missing")?;
            let local = row - start_at(section);
            if let Some(change) = section.changes.get(local) {
                return serde_json::to_value(change).map_err(|e| e.to_string());
            }
            if collapsed && section.len > 6 && local == 3 {
                return Ok(serde_json::json!({"left":null,"right":null,"change":null,"hidden":section.len - 6}));
            }
            let local = if collapsed && section.len > 6 && local > 3 { section.len - 7 + local } else { local };
            let left = section.left + local;
            let right = section.right + local;
            let text = self.left[self.lines[left].clone()].trim_end_matches(['\r', '\n']);
            let line = |number| serde_json::json!({"number":number,"parts":[{"text":text,"emphasis":false}]});
            Ok(serde_json::json!({"left":line(left + 1),"right":line(right + 1),"change":null,"hidden":0}))
        }).collect()
    }
}

pub fn diff(left: std::sync::Arc<str>, right: &str) -> Diff {
    let diff = TextDiff::configure()
        .timeout(std::time::Duration::from_secs(3))
        .diff_lines(left.as_ref(), right);
    let mut offset = 0;
    let lines = diff
        .old_slices()
        .iter()
        .map(|line| {
            let start = offset;
            offset += line.len();
            start..offset
        })
        .collect();
    let mut sections = Vec::new();
    let mut changes = Vec::new();
    let mut full_len = 0;
    let mut compact_len = 0;
    for op in diff.ops() {
        if op.tag() == DiffTag::Equal {
            let len = op.old_range().len();
            if len > 0 {
                sections.push(DiffSection {
                    full: full_len,
                    compact: compact_len,
                    left: op.old_range().start,
                    right: op.new_range().start,
                    len,
                    changes: Vec::new(),
                });
                full_len += len;
                compact_len += len.min(7);
            }
            continue;
        }
        let change = changes.len();
        changes.push((full_len, compact_len));
        let mut removed = Vec::new();
        let mut added = Vec::new();
        let refine = op.old_range().len().max(op.new_range().len()) < 128
            && op
                .old_range()
                .clone()
                .all(|i| diff.old_slices()[i].len() < 4096)
            && op
                .new_range()
                .clone()
                .all(|i| diff.new_slices()[i].len() < 4096);
        if refine {
            for line in diff.iter_inline_changes(op) {
                let parts = line
                    .iter_strings_lossy()
                    .map(|(emphasis, text)| DiffPart {
                        text: text.trim_end_matches(['\n', '\r']).into(),
                        emphasis,
                    })
                    .collect();
                match line.tag() {
                    ChangeTag::Delete => removed.push(DiffLine {
                        number: line.old_index().map_or(0, |i| i + 1),
                        parts,
                    }),
                    ChangeTag::Insert => added.push(DiffLine {
                        number: line.new_index().map_or(0, |i| i + 1),
                        parts,
                    }),
                    ChangeTag::Equal => {}
                }
            }
        } else {
            let line = |number, text: &str| DiffLine {
                number,
                parts: vec![DiffPart {
                    text: text.trim_end_matches(['\n', '\r']).into(),
                    emphasis: false,
                }],
            };
            removed.extend(op.old_range().map(|i| line(i + 1, diff.old_slices()[i])));
            added.extend(op.new_range().map(|i| line(i + 1, diff.new_slices()[i])));
        }
        let count = removed.len().max(added.len());
        let mut removed = removed.into_iter();
        let mut added = added.into_iter();
        let rows = (0..count)
            .map(|_| DiffRow {
                left: removed.next(),
                right: added.next(),
                change: Some(change),
                hidden: 0,
            })
            .collect();
        sections.push(DiffSection {
            full: full_len,
            compact: compact_len,
            left: op.old_range().start,
            right: op.new_range().start,
            len: count,
            changes: rows,
        });
        full_len += count;
        compact_len += count;
    }
    Diff {
        left,
        lines,
        sections,
        full_len,
        compact_len,
        changes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_pages_have_absolute_utf16_offsets() {
        let source: Arc<str> = "🌿\r\n".repeat(300).into();
        let index = search(
            source,
            Format::Txt,
            "Text",
            r"\r\n",
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(index.count, 300);
        let page = index.page(256);
        assert_eq!(page.len(), 44);
        assert_eq!((page[0].from, page[0].to), (1026, 1028));
        assert_eq!(
            replace("a\r\nb", r"\r\n", r"\t", Some([1, 3])).unwrap(),
            "a\tb"
        );
    }

    #[test]
    fn queries_target_existing_source_ranges() {
        let source: Arc<str> = "{ \"a/b\": [1, 2] }".into();
        let result = search(
            source.clone(),
            Format::Json,
            "JSONPath",
            "$['a/b'][1]",
            &AtomicBool::new(false),
        )
        .unwrap();
        let hit = &result.page(0)[0];
        assert_eq!(&source[hit.from..hit.to], "2");

        let source: Arc<str> = "<root xmlns:p=\"urn:test\"><p:item code=\"x\" /></root>".into();
        let result = search(
            source.clone(),
            Format::Xml,
            "XPath",
            "//p:item/@code",
            &AtomicBool::new(false),
        )
        .unwrap();
        let hit = &result.page(0)[0];
        assert_eq!(&source[hit.from..hit.to], "code");
    }

    #[test]
    fn compact_diff_retains_line_numbers_and_change_positions() {
        let common = (1..=12).map(|i| format!("same {i}\n")).collect::<String>();
        let result = diff(
            format!("{common}left side\n").into(),
            &format!("{common}right side\n"),
        );
        assert_eq!(result.len(false), 13);
        assert_eq!(result.len(true), 8);
        assert_eq!(result.change_at(0, true).unwrap(), 7);
        let rows = result.slice(true, 3, 5).unwrap();
        assert_eq!(rows[0]["hidden"], 6);
        assert_eq!(rows[1]["left"]["number"], 10);
        assert_eq!(rows[4]["change"], 0);
    }
}
