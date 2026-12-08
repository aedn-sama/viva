use crate::model::{check, Format, Result};
use quick_xml::{events::Event, Reader};
use serde_json::Value;
use std::{collections::HashMap, ops::Range, sync::atomic::AtomicBool};

struct JsonCursor<'a> {
    source: &'a str,
    position: usize,
    json5: bool,
    cancel: &'a AtomicBool,
}

pub trait JsonSink {
    fn start(&mut self, parent: Option<usize>, key: String, byte: usize) -> usize;
    fn finish(&mut self, id: usize, range: Range<usize>, scalar: bool);
}

impl JsonCursor<'_> {
    fn error(&self, message: &str) -> String {
        format!("{message} at byte {}", self.position + 1)
    }

    fn peek(&self) -> Option<u8> {
        self.source.as_bytes().get(self.position).copied()
    }

    fn trivia(&mut self) -> Result<()> {
        while self.position < self.source.len() {
            let tail = &self.source[self.position..];
            if self.json5 && tail.starts_with("//") {
                self.position += tail.find(['\n', '\r']).unwrap_or(tail.len());
            } else if self.json5 && tail.starts_with("/*") {
                let end = tail[2..]
                    .find("*/")
                    .ok_or_else(|| self.error("Unclosed comment"))?;
                self.position += end + 4;
            } else {
                let Some(ch) = tail.chars().next() else {
                    break;
                };
                if !matches!(ch, ' ' | '\r' | '\n' | '\t')
                    && !(self.json5 && (ch.is_whitespace() || ch == '\u{feff}'))
                {
                    break;
                }
                self.position += ch.len_utf8();
            }
        }
        Ok(())
    }

    fn token(&mut self) -> Result<Range<usize>> {
        let start = self.position;
        match self.peek() {
            Some(quote @ (b'"' | b'\'')) => {
                self.position += 1;
                loop {
                    let byte = self.peek().ok_or_else(|| self.error("Unclosed string"))?;
                    self.position += 1;
                    if byte == b'\\' {
                        if self.peek().is_some() {
                            self.position += 1;
                        }
                    } else if byte == quote {
                        break;
                    }
                    if self.position.is_multiple_of(16384) {
                        check(self.cancel)?;
                    }
                }
            }
            _ => {
                while let Some(ch) = self.source[self.position..].chars().next() {
                    if ch.is_whitespace() || matches!(ch, ',' | ':' | ']' | '}' | '/') {
                        break;
                    }
                    self.position += ch.len_utf8();
                }
            }
        }
        if self.position == start {
            return Err(self.error("Expected JSON value"));
        }
        Ok(start..self.position)
    }

    fn value(
        &mut self,
        sink: &mut impl JsonSink,
        parent: Option<usize>,
        key: String,
        depth: usize,
    ) -> Result<()> {
        check(self.cancel)?;
        if depth > 128 {
            return Err(self.error("JSON nesting exceeds 128 levels"));
        }
        self.trivia()?;
        let start = self.position;
        let id = sink.start(parent, key, start);
        let mut scalar = false;
        match self.peek() {
            Some(opening @ (b'{' | b'[')) => {
                self.position += 1;
                let closing = if opening == b'{' { b'}' } else { b']' };
                let mut index = 0;
                let mut after_comma = false;
                loop {
                    self.trivia()?;
                    if self.peek() == Some(closing) {
                        if after_comma && !self.json5 {
                            return Err(self.error("Unexpected trailing comma"));
                        }
                        self.position += 1;
                        break;
                    }
                    let key = if opening == b'{' {
                        let range = self.token()?;
                        let token = &self.source[range];
                        let key = if token.starts_with(['"', '\'']) {
                            if self.json5 && !token.starts_with('"') {
                                json5::from_str::<String>(token)
                                    .map_err(|e| self.error(&e.to_string()))?
                            } else {
                                serde_json::from_str::<String>(token)
                                    .or_else(|e| {
                                        if self.json5 {
                                            json5::from_str(token).map_err(|_| e)
                                        } else {
                                            Err(e)
                                        }
                                    })
                                    .map_err(|e| self.error(&e.to_string()))?
                            }
                        } else if self.json5 {
                            let parsed: serde_json::Map<String, Value> =
                                json5::from_str(&format!("{{{token}:0}}"))
                                    .map_err(|e| self.error(&e.to_string()))?;
                            parsed
                                .into_iter()
                                .next()
                                .map(|(key, _)| key)
                                .ok_or_else(|| self.error("Expected JSON5 key"))?
                        } else {
                            return Err(self.error("Expected quoted object key"));
                        };
                        self.trivia()?;
                        if self.peek() != Some(b':') {
                            return Err(self.error("Expected colon"));
                        }
                        self.position += 1;
                        key
                    } else {
                        index.to_string()
                    };
                    self.value(sink, Some(id), key, depth + 1)?;
                    index += 1;
                    self.trivia()?;
                    match self.peek() {
                        Some(b',') => {
                            self.position += 1;
                            after_comma = true;
                        }
                        Some(byte) if byte == closing => after_comma = false,
                        _ => return Err(self.error("Expected comma or end of container")),
                    }
                }
            }
            _ => {
                let token = &self.source[self.token()?];
                if let Err(error) = serde_json::from_str::<Value>(token) {
                    if !self.json5 || json5::from_str::<Value>(token).is_err() {
                        return Err(self.error(&error.to_string()));
                    }
                }
                scalar = true;
            }
        }
        sink.finish(id, start..self.position, scalar);
        Ok(())
    }
}

pub fn walk_json(
    source: &str,
    format: Format,
    cancel: &AtomicBool,
    sink: &mut impl JsonSink,
) -> Result<()> {
    let mut cursor = JsonCursor {
        source,
        position: usize::from(source.starts_with('\u{feff}')) * 3,
        json5: format == Format::Json5,
        cancel,
    };
    cursor.value(sink, None, "$".to_owned(), 0)?;
    cursor.trivia()?;
    if cursor.position != source.len() {
        return Err(cursor.error("Unexpected text after JSON value"));
    }
    Ok(())
}

#[derive(Default)]
struct PathSpans {
    paths: Vec<String>,
    spans: HashMap<String, Range<usize>>,
}

impl JsonSink for PathSpans {
    fn start(&mut self, parent: Option<usize>, key: String, _: usize) -> usize {
        let path = parent.map_or_else(String::new, |p| {
            format!(
                "{}/{}",
                self.paths[p],
                key.replace('~', "~0").replace('/', "~1")
            )
        });
        let id = self.paths.len();
        self.paths.push(path);
        id
    }

    fn finish(&mut self, id: usize, range: Range<usize>, _: bool) {
        self.spans
            .insert(std::mem::take(&mut self.paths[id]), range);
    }
}

pub fn json_spans(source: &str, format: Format) -> Result<HashMap<String, Range<usize>>> {
    let mut sink = PathSpans::default();
    walk_json(source, format, &AtomicBool::new(false), &mut sink)?;
    Ok(sink.spans)
}

pub fn xml_spans(source: &str) -> HashMap<Vec<usize>, Range<usize>> {
    let mut reader = Reader::from_str(source);
    let mut index = vec![0];
    let mut path = Vec::new();
    let mut spans = HashMap::new();
    while let Some(next) = index.last_mut() {
        let start = reader.buffer_position() as usize;
        let Ok(event) = reader.read_event() else {
            break;
        };
        let end = reader.buffer_position() as usize;
        match event {
            Event::Eof => break,
            Event::End(_) => {
                index.pop();
                path.pop();
            }
            Event::Decl(_) | Event::DocType(_) => {}
            Event::Text(_) if path.is_empty() => {}
            event => {
                path.push(*next);
                *next += 1;
                spans.insert(path.clone(), start..end);
                if matches!(event, Event::Start(_)) {
                    index.push(0);
                } else {
                    path.pop();
                }
            }
        }
    }
    spans
}
