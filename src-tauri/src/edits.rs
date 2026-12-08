use crate::model::{check, Result};
use serde::Deserialize;
use std::sync::atomic::AtomicBool;

#[derive(Deserialize)]
pub struct Edit {
    from: [usize; 2],
    to: [usize; 2],
    text: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Input {
    Full { text: String },
    Patch { base: u32, edits: Vec<Edit> },
}

pub fn line_starts(source: &str) -> Vec<usize> {
    let mut starts = vec![0];
    let mut cursor = 0;
    for byte in memchr::memchr2_iter(b'\r', b'\n', source.as_bytes()) {
        if byte < cursor {
            continue;
        }
        cursor = byte
            + 1
            + usize::from(
                source.as_bytes()[byte] == b'\r' && source.as_bytes().get(byte + 1) == Some(&b'\n'),
            );
        starts.push(cursor);
    }
    starts
}

fn byte_at(source: &str, lines: &[usize], [line, column]: [usize; 2]) -> Result<usize> {
    let start = *lines.get(line).ok_or("Edit line is out of bounds")?;
    let end = lines.get(line + 1).copied().unwrap_or(source.len());
    let line = source[start..end].trim_end_matches(['\r', '\n']);
    if line.is_ascii() {
        return if column <= line.len() {
            Ok(start + column)
        } else {
            Err("Edit column is out of bounds".into())
        };
    }
    let mut units = 0;
    for (byte, ch) in line.char_indices() {
        if units == column {
            return Ok(start + byte);
        }
        if units > column {
            return Err("Edit splits a Unicode character".into());
        }
        units += ch.len_utf16();
    }
    if units == column {
        Ok(start + line.len())
    } else {
        Err("Edit column is out of bounds".into())
    }
}

pub fn apply(
    source: &str,
    lines: &[usize],
    edits: Vec<Edit>,
    cancel: &AtomicBool,
) -> Result<String> {
    let mut previous = 0;
    let mut result = String::with_capacity(source.len());
    for edit in edits {
        check(cancel)?;
        let from = byte_at(source, lines, edit.from)?;
        let to = byte_at(source, lines, edit.to)?;
        if previous > from || from > to {
            return Err("Edit ranges must be ordered and non-overlapping".into());
        }
        result.push_str(&source[previous..from]);
        result.push_str(&edit.text);
        previous = to;
    }
    result.push_str(&source[previous..]);
    Ok(result)
}

const STRIDE: usize = 1024;

pub fn utf16_checkpoints(source: &str) -> Vec<usize> {
    if source.is_ascii() {
        return Vec::new();
    }
    let mut previous = 0;
    let mut offset = 0;
    (0..=source.len())
        .step_by(STRIDE)
        .map(|byte| {
            let byte = source.floor_char_boundary(byte);
            offset += source[previous..byte].encode_utf16().count();
            previous = byte;
            offset
        })
        .collect()
}

pub fn utf16_at(source: &str, checkpoints: &[usize], byte: usize) -> usize {
    if checkpoints.is_empty() {
        return byte;
    }
    let index = byte / STRIDE;
    let start = source.floor_char_boundary(index * STRIDE);
    checkpoints[index] + source[start..byte].encode_utf16().count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edits_address_utf16_columns_and_keep_crlf() {
        let original = "é🌿\r\nlast\r\n";
        let edits = vec![Edit {
            from: [0, 1],
            to: [1, 2],
            text: "🍂\r\n".into(),
        }];
        assert_eq!(
            apply(
                original,
                &line_starts(original),
                edits,
                &AtomicBool::new(false)
            )
            .unwrap(),
            "é🍂\r\nst\r\n"
        );
    }
}
