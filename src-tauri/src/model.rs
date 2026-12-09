use pulldown_cmark::{html, Event as MarkdownEvent, Options, Parser};
use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    ops::Range,
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock,
    },
};

pub type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Json,
    Json5,
    Jsonl,
    Xml,
    Csv,
    Md,
    Yaml,
    Toml,
    Sql,
    Abap,
    Txt,
    Log,
}

impl Format {
    pub fn detect(name: &str, source: &str) -> Self {
        let explicit = name
            .rsplit_once('.')
            .map(|(_, ext)| match ext.to_ascii_lowercase().as_str() {
                "json" => Self::Json,
                "json5" => Self::Json5,
                "jsonl" | "ndjson" => Self::Jsonl,
                "xml" => Self::Xml,
                "log" => Self::Log,
                "csv" => Self::Csv,
                "md" | "markdown" => Self::Md,
                "yaml" | "yml" => Self::Yaml,
                "toml" => Self::Toml,
                "sql" => Self::Sql,
                "abap" => Self::Abap,
                _ => Self::Txt,
            })
            .unwrap_or(Self::Txt);
        let sample = source.trim_start_matches('\u{feff}').trim_start();
        let prefix = &sample[..sample.floor_char_boundary(sample.len().min(16384))];
        if explicit == Self::Log
            || (matches!(explicit, Self::Txt | Self::Json | Self::Jsonl | Self::Csv)
                && looks_like_log(prefix))
        {
            return Self::Log;
        }
        let first = prefix.lines().next().unwrap_or("").trim_end();
        let upper = first.to_ascii_uppercase();
        let detected = if first.starts_with('<')
            && first
                .as_bytes()
                .get(1)
                .is_some_and(|b| b.is_ascii_alphabetic() || matches!(b, b'?' | b'!'))
        {
            Self::Xml
        } else if (first.starts_with("[[")
            || first
                .strip_prefix('[')
                .and_then(|line| line.strip_suffix(']'))
                .is_some_and(|table| table.split('.').all(simple_key)))
            && prefix.lines().skip(1).any(|line| line.contains('='))
        {
            Self::Toml
        } else if sample.starts_with("/*")
            && sample.len() <= 16384
            && json5::from_str::<Value>(sample).is_ok()
        {
            Self::Json5
        } else if sample.starts_with(['{', '[']) || sample.starts_with("//") {
            if matches!(explicit, Self::Jsonl | Self::Json5) {
                return explicit;
            }
            let mut rows = prefix.lines().filter(|l| !l.trim().is_empty());
            let jsonl = rows.by_ref().take(2).count() == 2
                && prefix
                    .lines()
                    .filter(|l| !l.trim().is_empty())
                    .take(2)
                    .all(|l| serde_json::from_str::<Value>(l).is_ok());
            if jsonl {
                Self::Jsonl
            } else if sample.starts_with("//")
                || (sample.len() <= 16384
                    && serde_json::from_str::<Value>(sample).is_err()
                    && json5::from_str::<Value>(sample).is_ok())
            {
                Self::Json5
            } else {
                Self::Json
            }
        } else if first.starts_with("# ")
            || first.starts_with("##")
            || first.starts_with("```")
            || prefix.contains("\n```")
            || prefix.contains("\n| ---")
        {
            Self::Md
        } else if [
            "REPORT ",
            "CLASS ",
            "TYPES:",
            "DATA:",
            "FUNCTION-POOL ",
            "METHOD ",
        ]
        .iter()
        .any(|k| upper.starts_with(k))
        {
            Self::Abap
        } else if [
            "SELECT ",
            "INSERT ",
            "UPDATE ",
            "DELETE ",
            "CREATE TABLE ",
            "ALTER TABLE ",
            "WITH ",
        ]
        .iter()
        .any(|k| upper.starts_with(k))
        {
            Self::Sql
        } else if detect_delimiter(prefix).is_some() {
            Self::Csv
        } else if first
            .split_once('=')
            .is_some_and(|(key, _)| simple_key(key.trim()))
        {
            Self::Toml
        } else if first == "---"
            || first
                .split_once(": ")
                .is_some_and(|(key, _)| simple_key(key.trim()))
        {
            Self::Yaml
        } else if first.starts_with("> ")
            || first.starts_with("- ")
            || first.starts_with("* ")
            || first.starts_with("1. ")
        {
            Self::Md
        } else {
            Self::Txt
        };
        match (explicit, detected) {
            (Self::Txt, guess) => guess,
            (Self::Json, Self::Json5 | Self::Jsonl | Self::Xml)
            | (Self::Xml, Self::Json | Self::Json5 | Self::Jsonl)
            | (Self::Csv, Self::Json | Self::Json5 | Self::Xml) => detected,
            _ => explicit,
        }
    }
}

static LOG_HEADER: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(concat!(
        r"(?ix)^(?:",
        r"\[?\d{4}[-/]\d\d[-/]\d\d[T\x20]\d\d:\d\d:\d\d[^\r\n]*?",
        r"(?:[;|\t]\s*\{|\s(?:stdout|stderr)\s[FP]\s|[\x20|;\t\]\-]+\[?(?:trace|debug|info(?:rmation)?|notice|warn(?:ing)?|error|err|fatal|critical|crit|panic)\b)",
        r"|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)\s+\S",
        r"|\[?(?:TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|CRITICAL)(?:\]|:)",
        r"|<\d{1,3}>\d{1,3}\s(?:\d{4}-\d\d-\d\dT|-)\S*\s",
        r"|(?:<\d{1,3}>)?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s\d\d:\d\d:\d\d\s",
        r"|[^\[]*\[\d{1,2}/[a-z]{3}/\d{4}:\d\d:\d\d:\d\d\s[+-]\d{4}\]\s\x22[^\x22]*\x22\s\d{3}\s",
        r"|\[[a-z]{3}\s[a-z]{3}\s+\d{1,2}\s\d\d:\d\d:\d\d[^\]]*\]\s\[\w+",
        r"|(?:\S+\s+)?(?:START|END|REPORT)\sRequestId:\s\S+",
        r"|[\w@.-]+=(?:\x22(?:\\.|[^\x22\\])*\x22|\S*)\s+(?:[\w@.-]+=\S*\s+)*(?:level|severity|msg|message|ts|time|timestamp|topic)=",
        r"|(?:level|severity|msg|message|ts|time|timestamp|topic)=(?:\x22(?:\\.|[^\x22\\])*\x22|\S*)\s+[\w@.-]+=",
        r")",
    ))
    .expect("static log header pattern")
});

static CLOUDWATCH_EXPORT: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(concat!(
        r#"(?s)^\s*(?:[\[{].*?"field"\s*:\s*"@(?:timestamp|message)""#,
        r#"|(?:\[|\{.*?"(?:events|logEvents)"\s*:\s*\[)\s*\{[^}]*"(?:ingestionTime|logStreamName|eventId)"\s*:"#,
        r#"|\{.*?"(?:events|logEvents)"\s*:\s*\[\s*\{[^}]*"(?:timestamp|message)"\s*:[^}]*"(?:timestamp|message)"\s*:)"#,
    ))
        .expect("static CloudWatch export pattern")
});

fn looks_like_log(sample: &str) -> bool {
    if CLOUDWATCH_EXPORT.is_match(sample) {
        return true;
    }
    sample.lines().take(32).any(|line| {
        let line = line.trim();
        if line.starts_with('{') {
            let Ok(Value::Object(fields)) = serde_json::from_str(line) else {
                return false;
            };
            let has = |keys: &[&str]| keys.iter().any(|key| fields.contains_key(*key));
            return has(&["@message", "@logStream", "kafkamessage"])
                || (has(&["topic"]) && has(&["partition", "offset", "group", "groupId"]))
                || (fields.get("specversion").and_then(Value::as_str) == Some("1.0")
                    && has(&["type"])
                    && has(&["source"]))
                || (has(&["log"]) && has(&["stream"]) && has(&["time"]))
                || (has(&[
                    "level",
                    "severity",
                    "severityText",
                    "Level",
                    "@l",
                    "log.level",
                ]) && has(&[
                    "msg",
                    "message",
                    "Message",
                    "RenderedMessage",
                    "@m",
                    "@mt",
                    "event",
                    "time",
                    "timestamp",
                    "ts",
                    "Timestamp",
                    "@t",
                ]));
        }
        LOG_HEADER.is_match(line)
    })
}

fn simple_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub fn check(cancel: &AtomicBool) -> Result<()> {
    if cancel.load(Ordering::Relaxed) {
        Err("Cancelled".into())
    } else {
        Ok(())
    }
}

fn detect_delimiter(source: &str) -> Option<u8> {
    b";,\t|"
        .iter()
        .copied()
        .filter_map(|delimiter| {
            let mut reader = csv::ReaderBuilder::new()
                .has_headers(false)
                .delimiter(delimiter)
                .from_reader(source.as_bytes());
            let mut fields = csv::ByteRecord::new();
            let mut records = 0;
            let mut columns = 0;
            while records < 8 && reader.read_byte_record(&mut fields).ok()? {
                columns = fields.len();
                records += 1;
            }
            (records >= 2 && columns >= 2).then_some((columns, delimiter))
        })
        .max_by_key(|&(columns, _)| columns)
        .map(|(_, delimiter)| delimiter)
}

pub struct CsvIndex {
    pub delimiter: u8,
    pub rows: Vec<Range<usize>>,
    pub columns: usize,
}

impl CsvIndex {
    pub fn build(source: &str, delimiter: Option<u8>, cancel: &AtomicBool) -> Result<Self> {
        let end = source.floor_char_boundary(source.len().min(32768));
        let sample = &source[..end];
        let sample = if end < source.len() {
            sample
                .rsplit_once('\n')
                .map_or(sample, |(prefix, _)| prefix)
        } else {
            sample
        };
        let delimiter = delimiter
            .or_else(|| detect_delimiter(sample))
            .unwrap_or(b',');
        if !matches!(delimiter, b';' | b',' | b'\t' | b'|') {
            return Err("Invalid CSV delimiter".into());
        }
        let mut reader = csv::ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .delimiter(delimiter)
            .from_reader(source.as_bytes());
        let mut row = csv::ByteRecord::new();
        let mut rows = Vec::new();
        let mut columns = 0;
        while reader
            .read_byte_record(&mut row)
            .map_err(|e| e.to_string())?
        {
            check(cancel)?;
            let pos = row.position().ok_or("CSV record has no position")?;
            rows.push(pos.byte() as usize..reader.position().byte() as usize);
            columns = columns.max(row.len());
        }
        Ok(Self {
            delimiter,
            rows,
            columns,
        })
    }

    pub fn slice(
        &self,
        source: &str,
        rows: Range<usize>,
        columns: Range<usize>,
    ) -> Result<Vec<Vec<String>>> {
        self.rows
            .get(rows)
            .ok_or("CSV row range is out of bounds")?
            .iter()
            .map(|range| {
                let mut reader = csv::ReaderBuilder::new()
                    .has_headers(false)
                    .flexible(true)
                    .delimiter(self.delimiter)
                    .from_reader(&source.as_bytes()[range.clone()]);
                let mut row = csv::StringRecord::new();
                reader.read_record(&mut row).map_err(|e| e.to_string())?;
                Ok(columns
                    .clone()
                    .map(|index| row.get(index).unwrap_or("").to_owned())
                    .collect())
            })
            .collect()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisibleNode<'a> {
    id: usize,
    depth: usize,
    key: &'a str,
    value_preview: &'a str,
    child_count: usize,
    is_expanded: bool,
    parent_index: Option<usize>,
    offset: usize,
}

struct TreeNode {
    parent: Option<usize>,
    depth: usize,
    key: String,
    value: String,
    children: Vec<usize>,
    expanded: bool,
    position: usize,
    byte: usize,
    lazy: Option<Range<usize>>,
}

#[derive(Default)]
pub struct Tree {
    arena: Vec<TreeNode>,
    visible: Vec<usize>,
}

impl Tree {
    fn push(&mut self, parent: Option<usize>, key: String, value: String, byte: usize) -> usize {
        let id = self.arena.len();
        self.arena.push(TreeNode {
            parent,
            depth: parent.map_or(0, |p| self.arena[p].depth + 1),
            key,
            value,
            children: Vec::new(),
            expanded: false,
            position: 0,
            byte,
            lazy: None,
        });
        if let Some(parent) = parent {
            self.arena[parent].children.push(id);
        } else {
            self.arena[id].position = self.visible.len();
            self.visible.push(id);
        }
        id
    }

    pub fn build(source: &str, format: Format, cancel: &AtomicBool) -> Result<Self> {
        let mut tree = Self::default();
        match format {
            Format::Jsonl => {
                let mut offset = 0;
                for (line_index, line) in source.split_inclusive('\n').enumerate() {
                    check(cancel)?;
                    if !line.trim().is_empty() {
                        let root = tree.push(
                            None,
                            format!("Line {}", line_index + 1),
                            String::new(),
                            offset,
                        );
                        tree.arena[root].lazy = Some(offset..offset + line.len());
                    }
                    offset += line.len();
                }
            }
            Format::Xml => {
                let mut reader = Reader::from_str(source);
                let mut parents = Vec::new();
                let mut root = false;
                loop {
                    check(cancel)?;
                    let byte = reader.buffer_position() as usize;
                    match reader.read_event().map_err(|e| e.to_string())? {
                        event @ (Event::Start(_) | Event::Empty(_)) => {
                            let (e, start) = match event {
                                Event::Start(e) => (e, true),
                                Event::Empty(e) => (e, false),
                                _ => unreachable!(),
                            };
                            if parents.is_empty() {
                                if root {
                                    return Err("XML has more than one document element".into());
                                }
                                root = true;
                            }
                            let key = String::from_utf8_lossy(e.name().as_ref()).into_owned();
                            let id = tree.push(parents.last().copied(), key, String::new(), byte);
                            for attr in e.attributes() {
                                let attr = attr.map_err(|e| e.to_string())?;
                                let key =
                                    format!("@{}", String::from_utf8_lossy(attr.key.as_ref()));
                                let value = attr
                                    .decode_and_unescape_value(reader.decoder())
                                    .map_err(|e| e.to_string())?;
                                tree.push(Some(id), key, preview(&value), byte);
                            }
                            if start {
                                parents.push(id);
                            }
                        }
                        Event::End(_) => {
                            parents.pop();
                        }
                        Event::Text(text) => {
                            let value = text.decode().map_err(|e| e.to_string())?;
                            if !value.trim().is_empty() {
                                if parents.is_empty() {
                                    return Err("Text outside the XML document element".into());
                                }
                                tree.push(
                                    parents.last().copied(),
                                    "#text".into(),
                                    preview(value.trim()),
                                    byte,
                                );
                            }
                        }
                        Event::CData(data) => {
                            if parents.is_empty() {
                                return Err("CDATA outside the XML document element".into());
                            }
                            let value = data.decode().map_err(|e| e.to_string())?;
                            tree.push(
                                parents.last().copied(),
                                "#cdata".into(),
                                preview(&value),
                                byte,
                            );
                        }
                        Event::GeneralRef(reference) => {
                            if parents.is_empty() {
                                return Err("Entity outside the XML document element".into());
                            }
                            let token = reference.decode().map_err(|e| e.to_string())?;
                            tree.push(
                                parents.last().copied(),
                                "#text".into(),
                                format!("&{token};"),
                                byte,
                            );
                        }
                        Event::Eof => break,
                        _ => {}
                    }
                }
                if !parents.is_empty() {
                    return Err("Unclosed XML element".into());
                }
                if !root {
                    return Err("XML has no document element".into());
                }
            }
            Format::Json | Format::Json5 => {
                let mut sink = TreeSink {
                    tree: &mut tree,
                    source,
                    root: None,
                    offset: 0,
                };
                crate::spans::walk_json(source, format, cancel, &mut sink)?;
            }
            _ => return Err("This format has no tree".into()),
        }
        if format != Format::Jsonl
            && tree.visible.len() == 1
            && (1..=64).contains(&tree.arena[0].children.len())
        {
            tree.toggle(0, source)?;
        }
        Ok(tree)
    }

    pub fn toggle(&mut self, index: usize, source: &str) -> Result<usize> {
        let id = *self
            .visible
            .get(index)
            .ok_or("Tree index is out of bounds")?;
        if let Some(range) = self.arena[id].lazy.clone() {
            let line = &source[range.clone()];
            // Validate a lazy line before mutating the arena so a failed expansion is retryable.
            parse_json(line, Format::Json).map_err(|e| format!("{}: {e}", self.arena[id].key))?;
            let first = self.arena.len();
            let mut sink = TreeSink {
                tree: self,
                source: line,
                root: Some(id),
                offset: range.start,
            };
            if let Err(error) =
                crate::spans::walk_json(line, Format::Json, &AtomicBool::new(false), &mut sink)
            {
                self.arena.truncate(first);
                self.arena[id].children.clear();
                return Err(error);
            }
            self.arena[id].lazy = None;
        }
        if self.arena[id].children.is_empty() {
            return Ok(self.visible.len());
        }
        if self.arena[id].expanded {
            let depth = self.arena[id].depth;
            let end = self.visible[index + 1..]
                .iter()
                .position(|&n| self.arena[n].depth <= depth)
                .map_or(self.visible.len(), |offset| index + 1 + offset);
            self.visible.drain(index + 1..end);
        } else {
            let mut stack: Vec<_> = self.arena[id].children.iter().rev().copied().collect();
            let mut expanded = Vec::new();
            while let Some(child) = stack.pop() {
                expanded.push(child);
                if self.arena[child].expanded {
                    stack.extend(self.arena[child].children.iter().rev().copied());
                }
            }
            self.visible.splice(index + 1..index + 1, expanded);
        }
        self.arena[id].expanded = !self.arena[id].expanded;
        for (position, &node) in self.visible.iter().enumerate().skip(index + 1) {
            self.arena[node].position = position;
        }
        Ok(self.visible.len())
    }

    pub fn len(&self) -> usize {
        self.visible.len()
    }

    pub fn slice(
        &self,
        start: usize,
        count: usize,
        offset_at: impl Fn(usize) -> usize,
    ) -> Vec<VisibleNode<'_>> {
        self.visible
            .iter()
            .skip(start)
            .take(count)
            .map(|&id| {
                let node = &self.arena[id];
                VisibleNode {
                    id,
                    key: &node.key,
                    depth: node.depth,
                    value_preview: &node.value,
                    child_count: node.children.len().max(usize::from(node.lazy.is_some())),
                    is_expanded: node.expanded,
                    parent_index: node.parent.map(|p| self.arena[p].position),
                    offset: offset_at(node.byte),
                }
            })
            .collect()
    }
}

struct TreeSink<'a> {
    tree: &'a mut Tree,
    source: &'a str,
    root: Option<usize>,
    offset: usize,
}

impl crate::spans::JsonSink for TreeSink<'_> {
    fn start(&mut self, parent: Option<usize>, key: String, byte: usize) -> usize {
        if parent.is_none() {
            if let Some(root) = self.root {
                return root;
            }
        }
        self.tree
            .push(parent, key, String::new(), byte + self.offset)
    }

    fn finish(&mut self, id: usize, range: Range<usize>, scalar: bool) {
        if scalar {
            self.tree.arena[id].value = preview(&self.source[range]);
        }
    }
}

fn preview(value: &str) -> String {
    let end = value.floor_char_boundary(value.len().min(280));
    if end == value.len() {
        value.to_owned()
    } else {
        format!("{}…", &value[..end])
    }
}

pub fn parse_json(source: &str, format: Format) -> Result<Value> {
    let source = source.trim_start_matches('\u{feff}');
    if format == Format::Json5 {
        json5::from_str(source).map_err(|e| e.to_string())
    } else {
        serde_json::from_str(source).map_err(|e| e.to_string())
    }
}

#[derive(Serialize)]
pub struct MarkdownPage {
    key: String,
    lines: usize,
    #[serde(skip)]
    pub html: String,
}

pub fn markdown(source: &str, cancel: &AtomicBool) -> Result<Vec<MarkdownPage>> {
    use std::hash::{DefaultHasher, Hash, Hasher};

    let options =
        Options::ENABLE_TABLES | Options::ENABLE_TASKLISTS | Options::ENABLE_STRIKETHROUGH;
    let mut pages = Vec::new();
    let mut events = Vec::new();
    let mut depth = 0usize;
    let mut lines = 0;
    for event in Parser::new_ext(source, options) {
        check(cancel)?;
        let event = match event {
            MarkdownEvent::Html(text) | MarkdownEvent::InlineHtml(text) => {
                MarkdownEvent::Text(text)
            }
            event => event,
        };
        match &event {
            MarkdownEvent::Start(_) => depth += 1,
            MarkdownEvent::End(_) => depth = depth.saturating_sub(1),
            MarkdownEvent::SoftBreak | MarkdownEvent::HardBreak | MarkdownEvent::Rule => lines += 1,
            _ => {}
        }
        events.push(event);
        if depth == 0 {
            lines += 1;
        }
        if depth > 0 || lines < 64 {
            continue;
        }
        let mut html = String::new();
        html::push_html(&mut html, events.drain(..));
        let mut hash = DefaultHasher::new();
        html.hash(&mut hash);
        pages.push(MarkdownPage {
            key: format!("{:x}", hash.finish()),
            lines,
            html,
        });
        lines = 0;
    }
    if !events.is_empty() {
        let mut html = String::new();
        html::push_html(&mut html, events.into_iter());
        let mut hash = DefaultHasher::new();
        html.hash(&mut hash);
        pages.push(MarkdownPage {
            key: format!("{:x}", hash.finish()),
            lines,
            html,
        });
    }
    Ok(pages)
}

pub fn pretty(source: &str, format: Format) -> Result<String> {
    if matches!(format, Format::Json | Format::Json5) {
        return serde_json::to_string_pretty(&parse_json(source, format)?)
            .map_err(|e| e.to_string());
    }
    if format != Format::Xml {
        return Err("Pretty Print requires XML, JSON or JSON5".into());
    }
    #[derive(Default)]
    struct Layout {
        mixed: bool,
        markup: bool,
        preserve: bool,
    }

    enum Part {
        Markup,
        Closing,
        Text { whitespace: bool },
    }

    let mut reader = Reader::from_str(source);
    let mut layouts = vec![Layout {
        markup: true,
        ..Layout::default()
    }];
    let mut parents = vec![0];
    let mut parts = Vec::new();
    loop {
        let start = reader.buffer_position() as usize;
        let event = reader.read_event().map_err(|e| e.to_string())?;
        let end = reader.buffer_position() as usize;
        let parent = *parents.last().ok_or("Invalid XML nesting")?;
        let depth = parents.len() - 1;
        let kind = match event {
            Event::Eof => break,
            Event::Start(ref tag) => {
                layouts[parent].markup = true;
                let mut preserve = layouts[parent].preserve;
                for attr in tag.attributes() {
                    let attr = attr.map_err(|e| e.to_string())?;
                    if attr.key.as_ref() == b"xml:space" {
                        preserve = attr.value.as_ref() == b"preserve";
                    }
                }
                parents.push(layouts.len());
                layouts.push(Layout {
                    preserve,
                    ..Layout::default()
                });
                Part::Markup
            }
            Event::End(_) => {
                parents.pop();
                Part::Closing
            }
            Event::Text(ref text) => {
                let whitespace = text.iter().all(u8::is_ascii_whitespace);
                layouts[parent].mixed |= !whitespace;
                Part::Text { whitespace }
            }
            Event::CData(_) | Event::GeneralRef(_) => {
                layouts[parent].mixed = true;
                Part::Text { whitespace: false }
            }
            _ => {
                layouts[parent].markup = true;
                Part::Markup
            }
        };
        parts.push((start..end, parent, depth, kind));
    }
    if parents.len() != 1 {
        return Err("Unclosed XML element".into());
    }
    let indent = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut result = String::with_capacity(source.len());
    for (range, parent, depth, kind) in parts {
        let layout = &layouts[parent];
        let reflow = layout.markup && !layout.mixed && !layout.preserve;
        let column = match kind {
            Part::Markup if reflow => Some(depth),
            Part::Closing if reflow => Some(depth.saturating_sub(1)),
            Part::Text { whitespace: true } if reflow => continue,
            _ => None,
        };
        if let Some(depth) = column {
            if !result.is_empty() {
                result.push_str(indent);
            }
            result.extend(std::iter::repeat_n(' ', depth * 2));
        }
        result.push_str(&source[range]);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_log_dialects_from_content_and_extension() {
        let cases = [
            ("runtime.LOG", "unstructured output"),
            (
                "unknown",
                r#"2026-12-09T15:51:32Z;INFO;consumer;{"topic":"orders"}"#,
            ),
            (
                "app.jsonl",
                r#"{"level":30,"time":1796831494000,"msg":"started"}"#,
            ),
            ("container.txt", "2026-12-09T15:51:32Z stdout F ready"),
            (
                "unknown",
                r#"ts=2026-12-09T15:51:32Z level=INFO msg="ready now""#,
            ),
            ("unknown", "<34>1 2026-12-09T15:51:32Z host app - - - ready"),
            ("unknown", "Dec  9 15:51:32 host app: ready"),
            (
                "unknown",
                r#"127.0.0.1 - - [09/Dec/2026:15:51:41 +0100] "GET /home HTTP/1.1" 404 12"#,
            ),
            (
                "unknown",
                "[Wed Dec  9 15:51:43.123456 2026] [core:error] code AH001",
            ),
            (
                "unknown",
                "2026/12/09 15:51:42 [error] 12#12: upstream failed",
            ),
            ("unknown", "REPORT RequestId: abcd Duration: 12 ms"),
            (
                "export.json",
                r#"{"events":[{"timestamp":1796831494000,"message":"ok","eventId":"x"}]}"#,
            ),
            ("unknown", "[INFO] ready"),
        ];
        for (name, text) in cases {
            assert!(Format::detect(name, text) == Format::Log, "{name}: {text}");
        }
        assert!(
            Format::detect("data.jsonl", "{\"name\":\"a\"}\n{\"name\":\"b\"}") == Format::Jsonl
        );
        assert!(Format::detect("settings.toml", "level = \"info\"") == Format::Toml);
    }

    #[test]
    fn csv_preserves_quoted_newlines_when_windowed() {
        let source = "head;name\r\n1;\"a\r\nb\"\r\n2;c";
        let index = CsvIndex::build(source, None, &AtomicBool::new(false)).unwrap();
        assert_eq!(
            (index.delimiter, index.columns, index.rows.len()),
            (b';', 2, 3)
        );
        assert_eq!(
            index.slice(source, 1..3, 1..2).unwrap(),
            [["a\r\nb"], ["c"]]
        );
    }

    #[test]
    fn jsonl_does_not_parse_unexpanded_records() {
        let source = "{\"ok\":[3]}\n\ninvalid\n";
        let mut tree = Tree::build(source, Format::Jsonl, &AtomicBool::new(false)).unwrap();
        assert_eq!(tree.len(), 2);
        assert!(tree.toggle(1, source).is_err());
        assert_eq!(tree.toggle(0, source).unwrap(), 3);
        assert_eq!(tree.slice(2, 1, |i| i)[0].key, "Line 3");
        assert_eq!(tree.toggle(0, source).unwrap(), 2);
    }

    #[test]
    fn strict_json_and_json5_are_distinct() {
        let source = "{unquoted:'ok', list:[0x1,],}";
        let cancel = AtomicBool::new(false);
        assert!(Tree::build(source, Format::Json, &cancel).is_err());
        let tree = Tree::build(source, Format::Json5, &cancel).unwrap();
        assert_eq!(tree.slice(1, 1, |i| i)[0].offset, 10);
        assert!(Tree::build("{\"key\": 1,}", Format::Json, &cancel).is_err());
        assert!(Tree::build("{}", Format::Json, &AtomicBool::new(true)).is_err());
    }

    #[test]
    fn markdown_pages_do_not_split_block_markup() {
        let mut source = (0..130)
            .map(|i| format!("Paragraph {i}\n\n"))
            .collect::<String>();
        source.push_str("```mermaid\nflowchart LR\nA-->B\n```");
        let pages = markdown(&source, &AtomicBool::new(false)).unwrap();
        assert_eq!(pages.len(), 3);
        assert!(pages
            .last()
            .unwrap()
            .html
            .contains("<pre><code class=\"language-mermaid\">"));
        assert!(!pages[0].html.contains("Paragraph 129"));
    }

    #[test]
    fn xml_formatting_preserves_mixed_text() {
        assert_eq!(
            pretty("<r><b />tail</r>", Format::Xml).unwrap(),
            "<r><b />tail</r>"
        );
        assert_eq!(
            pretty("<r><b /></r>", Format::Xml).unwrap(),
            "<r>\n  <b />\n</r>"
        );
        assert!(Tree::build("<a/><b/>", Format::Xml, &AtomicBool::new(false)).is_err());
    }
}
