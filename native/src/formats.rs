use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq, Hash)]
pub enum Format {
    Json,
    Json5,
    Jsonl,
    Xml,
    Yaml,
    Toml,
    Markdown,
    Csv,
    Sql,
    #[default]
    Text,
}

impl Format {
    pub const ALL: [Self; 10] = [
        Self::Json,
        Self::Json5,
        Self::Jsonl,
        Self::Xml,
        Self::Yaml,
        Self::Toml,
        Self::Markdown,
        Self::Csv,
        Self::Sql,
        Self::Text,
    ];

    pub fn extension(self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Json5 => "json5",
            Self::Jsonl => "jsonl",
            Self::Xml => "xml",
            Self::Yaml => "yaml",
            Self::Toml => "toml",
            Self::Markdown => "md",
            Self::Csv => "csv",
            Self::Sql => "sql",
            Self::Text => "txt",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Json => "JSON",
            Self::Json5 => "JSON5",
            Self::Jsonl => "JSONL",
            Self::Xml => "XML",
            Self::Yaml => "YAML",
            Self::Toml => "TOML",
            Self::Markdown => "Markdown",
            Self::Csv => "CSV",
            Self::Sql => "SQL",
            Self::Text => "Text",
        }
    }

    pub fn for_name(name: &str) -> Self {
        let extension = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        match extension.as_str() {
            "yml" => Self::Yaml,
            "markdown" => Self::Markdown,
            _ => Self::ALL
                .into_iter()
                .find(|format| format.extension() == extension)
                .unwrap_or_default(),
        }
    }

    pub fn is_structured(self) -> bool {
        !matches!(self, Self::Markdown | Self::Csv | Self::Sql | Self::Text)
    }
}

pub fn detect_paste(text: &str) -> Format {
    let source = text.trim();
    if source.is_empty() {
        return Format::Text;
    }
    if serde_json::from_str::<Value>(source).is_ok() {
        return Format::Json;
    }
    if source.starts_with('<') && sxd_document::parser::parse(source).is_ok() {
        return Format::Xml;
    }
    static SQL: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
        r"(?is)^(?:\s|--[^\n]*(?:\n|$)|/\*.*?\*/)*(?:select\s+(?:\*|\d|.+?\s+from\s+\S)|with\s+\S+\s+as\s*\(|insert\s+into\s+\S|update\s+\S+\s+set\s|delete\s+from\s+\S|create\s+(?:table|view|index)\s+\S|(?:commit|rollback|begin)\s*;)"
    ).expect("valid SQL detector")
    });
    if SQL.is_match(source) {
        return Format::Sql;
    }
    static MARKDOWN: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
        r"(?m)^\s{0,3}(?:#{1,6}\s+\S|```|~~~|>\s|[-*+]\s+\S|\d+[.)]\s+\S)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)"
    ).expect("valid Markdown detector")
    });
    if MARKDOWN.is_match(source) {
        Format::Markdown
    } else {
        Format::Text
    }
}

pub fn validate_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    let reserved = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || ["com", "lpt"].iter().any(|prefix| {
            stem.strip_prefix(prefix)
                .is_some_and(|n| n.len() == 1 && matches!(n.as_bytes()[0], b'1'..=b'9'))
        });
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.ends_with('.')
        || reserved
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
    {
        return Err("Invalid filename".into());
    }
    Ok(name.into())
}

pub fn with_extension(name: &str, format: Format) -> String {
    let stem = name
        .rsplit_once('.')
        .filter(|(stem, _)| !stem.is_empty())
        .map_or(name, |(stem, _)| stem);
    format!("{stem}.{}", format.extension())
}

pub fn parse_data(text: &str, format: Format) -> Result<Value, String> {
    let text = text.trim_start_matches('\u{feff}');
    match format {
        Format::Json => serde_json::from_str(text).map_err(|e| e.to_string()),
        Format::Json5 => json5::from_str(text).map_err(|e| e.to_string()),
        Format::Jsonl => {
            let mut records = Vec::new();
            for (index, line) in text.lines().enumerate() {
                records.push(
                    serde_json::from_str(line)
                        .map_err(|e| format!("JSONL line {}: {e}", index + 1))?,
                );
            }
            Ok(Value::Array(records))
        }
        Format::Yaml => serde_yaml_ng::from_str(text).map_err(|e| e.to_string()),
        Format::Toml => {
            let value = toml::from_str::<toml::Value>(text).map_err(|e| e.to_string())?;
            serde_json::to_value(value).map_err(|e| e.to_string())
        }
        _ => Err("Format has no data parser".into()),
    }
}

pub fn pretty_print(text: &str, format: Format) -> Result<String, String> {
    let formatted = match format {
        Format::Xml => return pretty_xml(text),
        Format::Toml => {
            toml::to_string_pretty(&toml::from_str::<toml::Value>(text).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?
        }
        Format::Jsonl => {
            let Value::Array(records) = parse_data(text, format)? else {
                return Err("Invalid JSONL".into());
            };
            records
                .iter()
                .map(serde_json::to_string)
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
                .join("\n")
        }
        Format::Yaml => {
            serde_yaml_ng::to_string(&parse_data(text, format)?).map_err(|e| e.to_string())?
        }
        Format::Json | Format::Json5 => {
            serde_json::to_string_pretty(&parse_data(text, format)?).map_err(|e| e.to_string())?
        }
        _ => return Err("Format has no pretty printer".into()),
    };
    Ok(format!("{}\n", formatted.trim_end()))
}

fn pretty_xml(text: &str) -> Result<String, String> {
    // Indentation changes the meaning of mixed content and xml:space documents.
    let package = sxd_document::parser::parse(text).map_err(|e| e.to_string())?;
    let mut pending: Vec<_> = package
        .as_document()
        .root()
        .children()
        .into_iter()
        .filter_map(|n| n.element())
        .collect();
    while let Some(element) = pending.pop() {
        let children = element.children();
        let has_elements = children.iter().any(|n| n.element().is_some());
        let has_text = children
            .iter()
            .any(|n| n.text().is_some_and(|t| !t.text().trim().is_empty()));
        let preserves_space = element.attributes().iter().any(|a| {
            a.name().namespace_uri() == Some("http://www.w3.org/XML/1998/namespace")
                && a.name().local_part() == "space"
                && a.value() == "preserve"
        });
        if (has_elements && has_text) || preserves_space {
            return Ok(text.to_owned());
        }
        pending.extend(children.into_iter().filter_map(|n| n.element()));
    }
    let mut reader = quick_xml::Reader::from_str(text);
    reader.config_mut().trim_text(true);
    let mut writer = quick_xml::Writer::new_with_indent(Vec::new(), b' ', 2);
    loop {
        let event = reader.read_event().map_err(|e| e.to_string())?;
        if matches!(event, quick_xml::events::Event::Eof) {
            break;
        }
        writer.write_event(event).map_err(|e| e.to_string())?;
    }
    let output = String::from_utf8(writer.into_inner()).map_err(|e| e.to_string())?;
    Ok(format!("{}\n", output.trim_end()))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NodeKind {
    Object,
    Array,
    String,
    Number,
    Boolean,
    Null,
}

#[derive(Debug)]
pub struct TreeNode {
    pub key: String,
    pub value: String,
    pub kind: NodeKind,
    pub children: Vec<usize>,
}

#[derive(Debug, Default)]
pub struct Tree {
    pub nodes: Vec<TreeNode>,
}

impl Tree {
    pub fn from_value(value: Value) -> Self {
        let mut tree = Self::default();
        tree.insert("root".into(), value);
        tree
    }

    fn insert(&mut self, key: String, value: Value) -> usize {
        let index = self.nodes.len();
        let (kind, summary) = match &value {
            Value::Object(v) => (NodeKind::Object, format!("{{{}}}", v.len())),
            Value::Array(v) => (NodeKind::Array, format!("[{}]", v.len())),
            Value::String(v) => (NodeKind::String, v.clone()),
            Value::Number(v) => (NodeKind::Number, v.to_string()),
            Value::Bool(v) => (NodeKind::Boolean, v.to_string()),
            Value::Null => (NodeKind::Null, "null".into()),
        };
        self.nodes.push(TreeNode {
            key,
            value: summary,
            kind,
            children: Vec::new(),
        });
        let children = match value {
            Value::Object(entries) => entries
                .into_iter()
                .map(|(key, v)| self.insert(key, v))
                .collect(),
            Value::Array(entries) => entries
                .into_iter()
                .enumerate()
                .map(|(i, v)| self.insert(i.to_string(), v))
                .collect(),
            _ => Vec::new(),
        };
        self.nodes[index].children = children;
        index
    }

    pub fn visible(&self, expanded: &HashSet<usize>, query: &str) -> Vec<(usize, usize)> {
        if self.nodes.is_empty() {
            return Vec::new();
        }
        let matched = if query.is_empty() {
            Vec::new()
        } else {
            let needle = query.to_lowercase();
            let mut matched = vec![false; self.nodes.len()];
            for (index, node) in self.nodes.iter().enumerate().rev() {
                matched[index] = node.key.to_lowercase().contains(&needle)
                    || node.value.to_lowercase().contains(&needle)
                    || node.children.iter().any(|&child| matched[child]);
            }
            matched
        };
        let mut pending = vec![(0, 0)];
        let mut rows = Vec::new();
        while let Some((index, depth)) = pending.pop() {
            if !matched.is_empty() && !matched[index] {
                continue;
            }
            rows.push((index, depth));
            if !query.is_empty() || expanded.contains(&index) {
                pending.extend(
                    self.nodes[index]
                        .children
                        .iter()
                        .rev()
                        .map(|&child| (child, depth + 1)),
                );
            }
        }
        rows
    }
}

fn xml_name(name: sxd_document::QName<'_>, prefix: Option<&str>) -> String {
    prefix.filter(|p| !p.is_empty()).map_or_else(
        || name.local_part().to_owned(),
        |p| format!("{p}:{}", name.local_part()),
    )
}

fn xml_element(element: sxd_document::dom::Element<'_>) -> Value {
    let mut entries = Map::new();
    for attribute in element.attributes() {
        entries.insert(
            format!(
                "@{}",
                xml_name(attribute.name(), attribute.preferred_prefix())
            ),
            Value::String(attribute.value().into()),
        );
    }
    let mut text = String::new();
    for child in element.children() {
        if let Some(child) = child.element() {
            let key = xml_name(child.name(), child.preferred_prefix());
            let value = xml_element(child);
            match entries.entry(key) {
                serde_json::map::Entry::Vacant(entry) => {
                    entry.insert(value);
                }
                serde_json::map::Entry::Occupied(mut entry) => {
                    if let Value::Array(values) = entry.get_mut() {
                        values.push(value);
                    } else {
                        let previous = entry.insert(Value::Null);
                        entry.insert(Value::Array(vec![previous, value]));
                    }
                }
            }
        } else if let Some(child) = child.text() {
            text.push_str(child.text());
        }
    }
    if entries.is_empty() {
        return Value::String(text);
    }
    if !text.trim().is_empty() {
        entries.insert("#text".into(), Value::String(text));
    }
    Value::Object(entries)
}

pub fn parse_tree(text: &str, format: Format, path: Option<&str>) -> Result<Tree, String> {
    if format != Format::Xml {
        let value = parse_data(text, format)?;
        let value = if let Some(path) = path {
            let query = serde_json_path::JsonPath::parse(path).map_err(|e| e.to_string())?;
            Value::Array(query.query(&value).all().into_iter().cloned().collect())
        } else {
            value
        };
        return Ok(Tree::from_value(value));
    }
    let package = sxd_document::parser::parse(text).map_err(|e| e.to_string())?;
    let document = package.as_document();
    let value = if let Some(path) = path {
        let mut context = sxd_xpath::Context::new();
        if let Some(root) = document.root().children().iter().find_map(|n| n.element()) {
            for ns in root.namespaces_in_scope() {
                if !ns.prefix().is_empty() {
                    context.set_namespace(ns.prefix(), ns.uri());
                }
            }
        }
        let expression = sxd_xpath::Factory::new()
            .build(path)
            .map_err(|e| e.to_string())?
            .ok_or("Empty XPath")?;
        let result = expression
            .evaluate(&context, document.root())
            .map_err(|e| e.to_string())?;
        match result {
            sxd_xpath::Value::Nodeset(nodes) => Value::Array(
                nodes
                    .document_order()
                    .into_iter()
                    .map(|n| {
                        n.element()
                            .map_or_else(|| Value::String(n.string_value()), xml_element)
                    })
                    .collect(),
            ),
            sxd_xpath::Value::Boolean(value) => Value::Bool(value),
            sxd_xpath::Value::Number(value) => {
                serde_json::to_value(value).map_err(|e| e.to_string())?
            }
            sxd_xpath::Value::String(value) => Value::String(value),
        }
    } else {
        let root = document
            .root()
            .children()
            .iter()
            .find_map(|n| n.element())
            .ok_or("No XML root")?;
        let mut entries = Map::new();
        entries.insert(
            xml_name(root.name(), root.preferred_prefix()),
            xml_element(root),
        );
        Value::Object(entries)
    };
    Ok(Tree::from_value(value))
}

#[derive(Debug, Default)]
pub struct CsvTable {
    pub rows: Vec<Vec<String>>,
    pub columns: usize,
}

pub fn parse_csv(text: &str, delimiter: u8) -> Result<CsvTable, String> {
    if !b",;|\t".contains(&delimiter) {
        return Err("Invalid delimiter".into());
    }
    let text = text.trim_start_matches('\u{feff}');
    if text.is_empty() {
        return Ok(CsvTable::default());
    }
    let mut table = CsvTable::default();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut chars = text.chars().peekable();
    let mut quoted = false;
    let mut closed = false;
    while let Some(character) = chars.next() {
        if quoted {
            if character == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    quoted = false;
                    closed = true;
                }
            } else {
                field.push(character);
            }
        } else if character == char::from(delimiter) {
            row.push(std::mem::take(&mut field));
            closed = false;
        } else if matches!(character, '\r' | '\n') {
            if character == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut field));
            table.columns = table.columns.max(row.len());
            table.rows.push(std::mem::take(&mut row));
            closed = false;
        } else if character == '"' && field.is_empty() && !closed {
            quoted = true;
        } else if closed || character == '"' {
            return Err("Invalid CSV quoting".into());
        } else {
            field.push(character);
        }
    }
    if quoted {
        return Err("Unterminated quoted field".into());
    }
    if !field.is_empty() || !row.is_empty() || !text.ends_with(['\r', '\n']) {
        row.push(field);
        table.columns = table.columns.max(row.len());
        table.rows.push(row);
    }
    Ok(table)
}

pub fn column_label(mut column: usize) -> String {
    let mut label = String::new();
    loop {
        label.insert(0, char::from(b'A' + (column % 26) as u8));
        if column < 26 {
            return label;
        }
        column = column / 26 - 1;
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Cell {
    pub row: usize,
    pub column: usize,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Selection {
    pub anchor: Cell,
    pub focus: Cell,
}

impl Selection {
    pub fn contains(self, row: usize, column: usize) -> bool {
        (self.anchor.row.min(self.focus.row)..=self.anchor.row.max(self.focus.row)).contains(&row)
            && (self.anchor.column.min(self.focus.column)
                ..=self.anchor.column.max(self.focus.column))
                .contains(&column)
    }
}

pub fn copy_cells(table: &CsvTable, selection: Selection) -> String {
    let top = selection.anchor.row.min(selection.focus.row);
    let bottom = selection
        .anchor
        .row
        .max(selection.focus.row)
        .min(table.rows.len().saturating_sub(1));
    let left = selection.anchor.column.min(selection.focus.column);
    let right = selection
        .anchor
        .column
        .max(selection.focus.column)
        .min(table.columns.saturating_sub(1));
    if top >= table.rows.len() || left >= table.columns {
        return String::new();
    }
    if top == bottom && left == right {
        return table.rows[top].get(left).cloned().unwrap_or_default();
    }
    (top..=bottom)
        .map(|row| {
            (left..=right)
                .map(|column| {
                    let value = table.rows[row]
                        .get(column)
                        .map(String::as_str)
                        .unwrap_or("");
                    if value.contains(['"', '\t', '\r', '\n']) {
                        format!("\"{}\"", value.replace('"', "\"\""))
                    } else {
                        value.into()
                    }
                })
                .collect::<Vec<_>>()
                .join("\t")
        })
        .collect::<Vec<_>>()
        .join("\r\n")
}

pub fn find_matches(text: &str, query: &str) -> Vec<std::ops::Range<usize>> {
    if query.is_empty() {
        return Vec::new();
    }
    regex::RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map(|regex| regex.find_iter(text).map(|found| found.range()).collect())
        .unwrap_or_default()
}

pub fn replace_matches(text: &str, query: &str, replacement: &str) -> String {
    let matches = find_matches(text, query);
    let mut output = String::with_capacity(text.len());
    let mut cursor = 0;
    for found in matches {
        output.push_str(&text[cursor..found.start]);
        output.push_str(replacement);
        cursor = found.end;
    }
    output.push_str(&text[cursor..]);
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_all_data_formats_and_preserves_large_json_integers() {
        for (source, format) in [
            (r#"{"x":1}"#, Format::Json),
            ("// note\n{x:1}", Format::Json5),
            ("x: 1\n", Format::Yaml),
            ("x = 1\n", Format::Toml),
        ] {
            assert_eq!(parse_data(source, format).unwrap(), json!({"x":1}));
            assert!(parse_data(&pretty_print(source, format).unwrap(), format).is_ok());
        }
        let source = "{\"number\":9007199254740993123456789}";
        assert!(
            pretty_print(source, Format::Json)
                .unwrap()
                .contains("9007199254740993123456789")
        );
        assert!(
            pretty_print(
                "integer = 9223372036854775807\ndate = 2026-11-15\n",
                Format::Toml
            )
            .unwrap()
            .contains("9223372036854775807")
        );
    }

    #[test]
    fn jsonl_preserves_one_record_per_line_and_reports_blank_or_invalid_lines() {
        let source = "{\"a\":1}\r\n{\"a\":2}\r\n";
        assert_eq!(
            pretty_print(source, Format::Jsonl).unwrap(),
            "{\"a\":1}\n{\"a\":2}\n"
        );
        assert!(
            parse_data("{}\n\n{}", Format::Jsonl)
                .unwrap_err()
                .contains("line 2")
        );
        assert!(
            parse_data("{}\nbroken", Format::Jsonl)
                .unwrap_err()
                .contains("line 2")
        );
    }

    #[test]
    fn invalid_formats_never_return_success_shaped_values() {
        for (source, format) in [
            ("{", Format::Json),
            ("<a></b>", Format::Xml),
            ("x = [", Format::Toml),
        ] {
            assert!(pretty_print(source, format).is_err());
            assert!(parse_tree(source, format, None).is_err());
        }
        assert!(pretty_print("text", Format::Text).is_err());
    }

    #[test]
    fn xml_formats_elements_but_preserves_mixed_content_space_and_comments() {
        let source = "<?xml version=\"1.0\"?><!-- note --><root><a>1</a><b>2</b></root>";
        let formatted = pretty_print(source, Format::Xml).unwrap();
        assert!(formatted.contains("<!-- note -->"));
        assert!(formatted.contains("\n  <a>1</a>"));
        assert!(parse_tree(&formatted, Format::Xml, None).is_ok());
        for source in [
            "<p>Hello <b>world</b> !</p>",
            "<root xml:space=\"preserve\"> <a/> </root>",
        ] {
            assert_eq!(pretty_print(source, Format::Xml).unwrap(), source);
        }
    }

    #[test]
    fn jsonpath_and_xpath_handle_nodes_attributes_scalars_and_empty_results() {
        let text = r#"{"items":[{"name":"Alice"},{"name":"Bob"}]}"#;
        let tree = parse_tree(text, Format::Json, Some("$.items[*].name")).unwrap();
        assert_eq!(tree.nodes.len(), 3);
        assert_eq!(tree.nodes[1].value, "Alice");
        assert!(parse_tree(text, Format::Json, Some("invalid")).is_err());
        assert_eq!(
            parse_tree(text, Format::Json, Some("$.missing"))
                .unwrap()
                .nodes[0]
                .value,
            "[0]"
        );
        let xml = "<root><item id=\"1\">Alice</item><item id=\"2\">Bob</item></root>";
        let tree = parse_tree(xml, Format::Xml, Some("//item/@id")).unwrap();
        assert_eq!(tree.nodes[2].value, "2");
        assert_eq!(
            parse_tree(xml, Format::Xml, Some("count(//item)"))
                .unwrap()
                .nodes[0]
                .value,
            "2.0"
        );
        assert!(parse_tree(xml, Format::Xml, Some("//[")).is_err());
        assert_eq!(
            parse_tree(
                "<r xmlns:n=\"urn:test\"><n:item>yes</n:item></r>",
                Format::Xml,
                Some("//n:item")
            )
            .unwrap()
            .nodes[1]
                .value,
            "yes"
        );
    }

    #[test]
    fn tree_virtual_rows_only_include_expanded_nodes_and_search_ancestors() {
        let tree = Tree::from_value(json!({"items":[{"name":"Alice"},{"name":"Bob"}]}));
        assert_eq!(tree.visible(&HashSet::new(), "").len(), 1);
        assert_eq!(tree.visible(&HashSet::from([0]), "").len(), 2);
        let rows = tree.visible(&HashSet::new(), "alice");
        assert_eq!(rows.len(), 4);
        assert_eq!(tree.nodes[rows.last().unwrap().0].value, "Alice");
        assert!(tree.visible(&HashSet::from([0]), "missing").is_empty());
        let large = Tree::from_value(Value::Array((0..100_000).map(Value::from).collect()));
        assert_eq!(large.visible(&HashSet::new(), "").len(), 1);
        assert_eq!(large.visible(&HashSet::from([0]), "").len(), 100_001);
    }

    #[test]
    fn csv_handles_all_delimiters_unicode_quoted_fields_crlf_and_ragged_rows() {
        for delimiter in *b",;|\t" {
            let d = char::from(delimiter);
            let source = format!(
                "\u{feff}name{d}value{d}note\r\nÉloïse{d}001{d}\"a{d}b\"\r\n\"a\"\"b\"{d}\"line\nnext\"\r\n"
            );
            let table = parse_csv(&source, delimiter).unwrap();
            assert_eq!(table.columns, 3);
            assert_eq!(table.rows.len(), 3);
            assert_eq!(table.rows[1], vec!["Éloïse", "001", &format!("a{d}b")]);
            assert_eq!(table.rows[2], vec!["a\"b", "line\nnext"]);
        }
        assert_eq!(parse_csv("a,b\n,", b',').unwrap().rows[1], vec!["", ""]);
        assert!(parse_csv("\"unterminated", b',').is_err());
        assert!(parse_csv("\"a\"x,b", b',').is_err());
        assert!(parse_csv("a\"b,c", b',').is_err());
        assert!(parse_csv("a", b':').is_err());
        assert!(parse_csv("", b',').unwrap().rows.is_empty());
    }

    #[test]
    fn csv_selection_keeps_exact_values_and_quotes_rectangular_tsv() {
        let table = parse_csv("name,note\n001,\"line\nnext\"", b',').unwrap();
        assert_eq!(
            copy_cells(
                &table,
                Selection {
                    anchor: Cell { row: 1, column: 0 },
                    focus: Cell { row: 1, column: 0 }
                }
            ),
            "001"
        );
        assert_eq!(
            copy_cells(
                &table,
                Selection {
                    anchor: Cell { row: 1, column: 1 },
                    focus: Cell { row: 0, column: 0 }
                }
            ),
            "name\tnote\r\n001\t\"line\nnext\""
        );
        assert_eq!(column_label(0), "A");
        assert_eq!(column_label(25), "Z");
        assert_eq!(column_label(26), "AA");
    }

    #[test]
    fn searches_unicode_case_insensitively_without_corrupting_byte_boundaries() {
        let text = "Éloïse says HELLO. hello $1";
        let found = find_matches(text, "hello");
        assert_eq!(found.len(), 2);
        assert_eq!(&text[found[0].clone()], "HELLO");
        assert_eq!(
            replace_matches(text, "HELLO", "$2"),
            "Éloïse says $2. $2 $1"
        );
        assert!(find_matches(text, "").is_empty());
        assert_eq!(find_matches("α[1]α", "[1]"), vec![2..5]);
    }

    #[test]
    fn validates_windows_filenames_and_detects_common_pastes() {
        for name in [
            "", "../file", "nul.txt", "COM1", "lpt9.txt", "file.", "x\ny",
        ] {
            assert!(validate_name(name).is_err(), "{name}");
        }
        assert_eq!(validate_name("élève.notes.txt").unwrap(), "élève.notes.txt");
        assert_eq!(
            with_extension("my.notes.txt", Format::Json),
            "my.notes.json"
        );
        for (source, format) in [
            ("{}", Format::Json),
            ("<r/>", Format::Xml),
            ("# Title", Format::Markdown),
            ("SELECT * FROM items;", Format::Sql),
            ("plain text", Format::Text),
        ] {
            assert_eq!(detect_paste(source), format);
        }
    }
}
