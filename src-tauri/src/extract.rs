//! 첨부 파일의 글 꺼내기 — 업무 보드의 **요청 분석**(`review.rs`)이 쓴다.
//!
//! * **Office Open XML**(docx · xlsx · pptx)과 **hwpx** 는 zip 안의 XML 이다. 이미 있는 `zip` 크레이트로 열고, XML 은 손으로
//!   짠 작은 스캐너(`xml_walk`)로 훑는다 — 글 노드만 모으면 되므로 DOM · 스키마가 필요 없다.
//!   * docx `word/document.xml` 의 `<w:t>`(문단 → 줄, 표 칸 → ` | `)
//!   * pptx `ppt/slides/slideN.xml`(번호순, `## 슬라이드 N`) 의 `<a:t>`
//!   * xlsx `xl/workbook.xml`(시트 이름 · 순서) + `xl/sharedStrings.xml` + 시트의 셀 → 시트별 탭 구분 행
//!   * hwpx `Contents/sectionN.xml` 의 `<hp:t>`
//! * **DRM 판별**(`detect_drm`) — 사내 문서 보안(DRM)이 걸린 파일은 겉의 확장자와 속의 바이트가 다르다. 알려진 머리
//!   표식(SoftCamp `SCDSA` · Fasoo · MarkAny · NASCA …), zip 이어야 할 문서가 zip 이 아님(OLE 로 감싼 암호 · IRM 문서
//!   포함), 글이어야 할 파일에 제어 문자가 가득함을 본다. 판별은 짐작이다 — 사유 글에 그렇게 적는다.
//!
//! 압축 폭탄을 막으려고 항목 하나를 푸는 크기(`ENTRY_LIMIT`)와 꺼내는 글자 수(`cap`)에 상한을 둔다.

use std::io::{Read, Seek};

/// 압축을 푼 XML 항목 하나의 상한.
pub const ENTRY_LIMIT: u64 = 64 * 1024 * 1024;
/// 시트 하나에서 읽는 행 · 열 상한.
const SHEET_ROWS: usize = 2_000;
const SHEET_COLS: usize = 60;

const ZIP_MAGIC: &[u8] = b"PK\x03\x04";
const OLE_MAGIC: &[u8] = &[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

/// 글을 꺼내는 문서 형식인가.
pub fn is_office(ext: &str) -> bool {
    matches!(ext, "docx" | "docm" | "xlsx" | "xlsm" | "pptx" | "pptm" | "hwpx")
}

/// 형식 이름 — 화면 · 리포트에 쓴다.
pub fn office_label(ext: &str) -> &'static str {
    match ext {
        "docx" | "docm" => "Word 문서",
        "xlsx" | "xlsm" => "Excel 통합 문서",
        "pptx" | "pptm" => "PowerPoint 프레젠테이션",
        "hwpx" => "한글 문서(hwpx)",
        _ => "문서",
    }
}

/// 머리 표식 — (찾을 글(대문자), 이름).
const MARKERS: [(&str, &str); 10] = [
    ("SCDSA", "SoftCamp"),
    ("SOFTCAMP", "SoftCamp"),
    ("DRMONE", "Fasoo"),
    ("FASOO", "Fasoo"),
    ("FSDRM", "Fasoo"),
    ("MARKANY", "MarkAny"),
    ("DOCUMENT SAFER", "MarkAny"),
    ("NASCA DRM", "NASCA"),
    ("DIGITAL RIGHTS", "DRM"),
    ("DRM FILE", "DRM"),
];

fn find_marker(bytes: &[u8]) -> Option<&'static str> {
    let up: Vec<u8> = bytes.iter().map(|b| b.to_ascii_uppercase()).collect();
    MARKERS
        .iter()
        .find(|(m, _)| up.windows(m.len()).any(|w| w == m.as_bytes()))
        .map(|(_, name)| *name)
}

/// 글이어야 할 바이트가 바이너리인가 — BOM 이 없는데 NUL · 제어 문자가 10% 를 넘는다.
fn looks_binary(head: &[u8]) -> bool {
    if head.is_empty()
        || head.starts_with(&[0xEF, 0xBB, 0xBF])
        || head.starts_with(&[0xFF, 0xFE])
        || head.starts_with(&[0xFE, 0xFF])
    {
        return false;
    }
    let sample = &head[..head.len().min(4096)];
    let bad = sample
        .iter()
        .filter(|&&b| b == 0 || (b < 0x20 && !matches!(b, b'\t' | b'\n' | b'\r' | 0x0C | 0x1B)))
        .count();
    bad * 10 > sample.len()
}

/// DRM(문서 보안)으로 암호화된 것으로 보이면 그 사유. `head` 는 파일 앞부분(4KB 정도), `ext` 는 소문자 확장자,
/// `textual` 은 글 파일이어야 하는 형식인가.
pub fn detect_drm(head: &[u8], ext: &str, textual: bool) -> Option<String> {
    // 머리 표식은 파일 맨 앞에 붙는다 — 본문에 회사 이름이 적힌 글 파일을 잘못 거르지 않게 앞 64바이트만 본다.
    let start = &head[..head.len().min(64)];
    if let Some(name) = find_marker(start) {
        return Some(format!("DRM({name}) 으로 암호화된 파일로 보입니다"));
    }
    if is_office(ext) && !head.starts_with(ZIP_MAGIC) {
        if head.starts_with(OLE_MAGIC) {
            return Some("암호가 걸렸거나 DRM(IRM · 보안 등급)으로 보호된 문서로 보입니다".into());
        }
        return Some(match find_marker(&head[..head.len().min(1024)]) {
            Some(name) => format!("DRM({name}) 으로 암호화된 파일로 보입니다"),
            None => format!("{} 형식이 아닙니다 — DRM 으로 암호화된 것으로 보입니다", office_label(ext)),
        });
    }
    if textual && looks_binary(head) {
        return Some("글자로 읽히지 않습니다 — DRM 으로 암호화된 것으로 보입니다".into());
    }
    None
}

// ---------------------------------------------------------------------------
// 작은 XML 스캐너
// ---------------------------------------------------------------------------

#[derive(Debug, PartialEq)]
enum Ev<'a> {
    /// 여는 태그 — 이름, 속성 글, 스스로 닫힘.
    Open(&'a str, &'a str, bool),
    Close(&'a str),
    Text(&'a str),
}

/// XML 을 앞에서부터 훑는다. 선언 · 주석 · DOCTYPE 은 건너뛰고 CDATA 는 글로 넘긴다. 엔티티는 풀지 않는다(`unescape`).
fn xml_walk<'a>(xml: &'a str, mut f: impl FnMut(Ev<'a>) -> bool) {
    let b = xml.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'<' {
            let end = xml[i..].find('<').map(|n| i + n).unwrap_or(b.len());
            if !f(Ev::Text(&xml[i..end])) {
                return;
            }
            i = end;
            continue;
        }
        let rest = &xml[i..];
        if rest.starts_with("<!--") {
            i += rest.find("-->").map(|n| n + 3).unwrap_or(rest.len());
        } else if let Some(body) = rest.strip_prefix("<![CDATA[") {
            let n = body.find("]]>").unwrap_or(body.len());
            if !f(Ev::Text(&body[..n])) {
                return;
            }
            i += 9 + n + 3.min(body.len() - n);
        } else if rest.starts_with("<?") || rest.starts_with("<!") {
            i += rest.find('>').map(|n| n + 1).unwrap_or(rest.len());
        } else {
            let Some(n) = rest.find('>') else { return };
            let inner = &rest[1..n];
            i += n + 1;
            let ev = if let Some(name) = inner.strip_prefix('/') {
                Ev::Close(name.trim())
            } else {
                let closed = inner.ends_with('/');
                let inner = inner.trim_end_matches('/');
                let (name, attrs) = match inner.find(|c: char| c.is_whitespace()) {
                    Some(k) => (&inner[..k], &inner[k..]),
                    None => (inner, ""),
                };
                Ev::Open(name, attrs, closed)
            };
            if !f(ev) {
                return;
            }
        }
    }
}

/// 속성 하나의 값(엔티티 푼 것). 이름은 정확히 같아야 한다(`r` 은 `r:id` 와 다르다).
fn attr(attrs: &str, key: &str) -> Option<String> {
    let mut rest = attrs;
    loop {
        rest = rest.trim_start();
        let eq = rest.find('=')?;
        let name = rest[..eq].trim();
        let after = rest[eq + 1..].trim_start();
        let q = after.chars().next()?;
        if q != '"' && q != '\'' {
            return None;
        }
        let close = after[1..].find(q)? + 1;
        let value = &after[1..close];
        if name == key {
            return Some(unescape(value));
        }
        rest = &after[close + 1..];
    }
}

/// XML 엔티티 — 이름 다섯 개와 숫자 참조.
pub fn unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(k) = rest.find('&') {
        out.push_str(&rest[..k]);
        let tail = &rest[k..];
        let Some(end) = tail.find(';').filter(|&e| e <= 12) else {
            out.push('&');
            rest = &tail[1..];
            continue;
        };
        let ent = &tail[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ if ent.starts_with("#x") || ent.starts_with("#X") => u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse::<u32>().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &tail[end + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// 글자 수 상한을 지키며 모은다.
struct Sink {
    out: String,
    chars: usize,
    cap: usize,
    full: bool,
}

impl Sink {
    fn new(cap: usize) -> Self {
        Sink { out: String::new(), chars: 0, cap, full: false }
    }
    fn push(&mut self, s: &str) {
        if self.full {
            return;
        }
        for c in s.chars() {
            if self.chars >= self.cap {
                self.full = true;
                return;
            }
            self.out.push(c);
            self.chars += 1;
        }
    }
    /// 줄을 끝낸다 — 빈 줄은 둘 이상 겹치지 않게.
    fn newline(&mut self) {
        let t = self.out.trim_end_matches([' ', '\t']).len();
        self.out.truncate(t);
        if !self.out.is_empty() && !self.out.ends_with("\n\n") {
            self.push("\n");
        }
    }
}

// ---------------------------------------------------------------------------
// 문서별
// ---------------------------------------------------------------------------

/// 글을 꺼내지 못한 까닭.
#[derive(Debug, PartialEq)]
pub enum OfficeError {
    /// 문서 구조가 아니다 — DRM 으로 암호화된 것으로 보인다.
    Encrypted(String),
    /// 그 밖의 실패(깨진 파일 · 너무 큰 항목).
    Bad(String),
}

#[derive(Debug)]
pub struct OfficeText {
    pub text: String,
    /// 원본 글자 수(상한에 걸렸으면 상한까지 센 값).
    pub truncated: bool,
}

fn read_entry<R: Read + Seek>(zip: &mut zip::ZipArchive<R>, name: &str) -> Result<Option<String>, OfficeError> {
    let mut f = match zip.by_name(name) {
        Ok(f) => f,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(e) => return Err(OfficeError::Bad(format!("문서 안의 {name} 을 읽지 못했습니다: {e}"))),
    };
    if f.size() > ENTRY_LIMIT {
        return Err(OfficeError::Bad(format!("문서 안의 {name} 이 너무 큽니다")));
    }
    let mut bytes = Vec::new();
    f.by_ref()
        .take(ENTRY_LIMIT)
        .read_to_end(&mut bytes)
        .map_err(|e| OfficeError::Bad(format!("문서 안의 {name} 을 풀지 못했습니다: {e}")))?;
    Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}

/// `prefix<N>.xml` 항목을 번호순으로.
fn numbered(zip: &zip::ZipArchive<impl Read + Seek>, prefix: &str) -> Vec<(u32, String)> {
    let mut v: Vec<(u32, String)> = zip
        .file_names()
        .filter_map(|n| {
            let num = n.strip_prefix(prefix)?.strip_suffix(".xml")?;
            num.parse::<u32>().ok().map(|k| (k, n.to_string()))
        })
        .collect();
    v.sort();
    v
}

/// 문단 · 표가 있는 본문(docx · hwpx) — `t` 글 태그, `p` 문단, 표 칸 `tc` · 행 `tr`.
fn paragraphs(xml: &str, sink: &mut Sink, t: &str, p: &str, tc: &str, tr: &str, tab: &str) {
    let mut in_t = false;
    let mut cell = 0usize;
    // 문단 속성의 탭 위치 목록(`<w:tabs><w:tab w:pos=…/></w:tabs>`)은 글의 탭이 아니다.
    let tabs = format!("{tab}s");
    let mut in_tabs = false;
    xml_walk(xml, |ev| {
        match ev {
            Ev::Open(n, _, closed) if n == t => in_t = !closed,
            Ev::Close(n) if n == t => in_t = false,
            Ev::Open(n, _, closed) if n == tabs => in_tabs = !closed,
            Ev::Close(n) if n == tabs => in_tabs = false,
            Ev::Open(n, _, _) if n == tab && !in_tabs => sink.push("\t"),
            Ev::Open(n, _, true) if n.ends_with(":br") || n.ends_with(":lineBreak") => sink.push("\n"),
            Ev::Open(n, _, false) if n == tc => cell += 1,
            Ev::Close(n) if n == p => {
                if cell > 0 {
                    sink.push(" ");
                } else {
                    sink.newline();
                }
            }
            Ev::Close(n) if n == tc => {
                cell = cell.saturating_sub(1);
                sink.push(" | ");
            }
            Ev::Close(n) if n == tr => sink.newline(),
            Ev::Text(s) if in_t => sink.push(&unescape(s)),
            _ => {}
        }
        !sink.full
    });
}

fn docx<R: Read + Seek>(zip: &mut zip::ZipArchive<R>, sink: &mut Sink) -> Result<(), OfficeError> {
    let xml = read_entry(zip, "word/document.xml")?
        .ok_or_else(|| OfficeError::Encrypted("Word 본문(word/document.xml)이 없습니다 — DRM 으로 암호화된 것으로 보입니다".into()))?;
    paragraphs(&xml, sink, "w:t", "w:p", "w:tc", "w:tr", "w:tab");
    Ok(())
}

fn hwpx<R: Read + Seek>(zip: &mut zip::ZipArchive<R>, sink: &mut Sink) -> Result<(), OfficeError> {
    let sections = numbered(zip, "Contents/section");
    if sections.is_empty() {
        return Err(OfficeError::Encrypted("한글 본문(Contents/section*.xml)이 없습니다 — DRM 으로 암호화된 것으로 보입니다".into()));
    }
    for (_, name) in sections {
        if let Some(xml) = read_entry(zip, &name)? {
            paragraphs(&xml, sink, "hp:t", "hp:p", "hp:tc", "hp:tr", "hp:tab");
            sink.newline();
        }
        if sink.full {
            break;
        }
    }
    Ok(())
}

fn pptx<R: Read + Seek>(zip: &mut zip::ZipArchive<R>, sink: &mut Sink) -> Result<(), OfficeError> {
    let slides = numbered(zip, "ppt/slides/slide");
    if slides.is_empty() {
        return Err(OfficeError::Encrypted("슬라이드(ppt/slides)가 없습니다 — DRM 으로 암호화된 것으로 보입니다".into()));
    }
    for (k, name) in slides {
        let Some(xml) = read_entry(zip, &name)? else { continue };
        sink.newline();
        sink.push(&format!("## 슬라이드 {k}\n"));
        let mut in_t = false;
        xml_walk(&xml, |ev| {
            match ev {
                Ev::Open("a:t", _, closed) => in_t = !closed,
                Ev::Close("a:t") => in_t = false,
                Ev::Open("a:br", _, _) => sink.push("\n"),
                Ev::Close("a:p") => sink.newline(),
                Ev::Text(s) if in_t => sink.push(&unescape(s)),
                _ => {}
            }
            !sink.full
        });
        if sink.full {
            break;
        }
    }
    Ok(())
}

/// `B12` → 열 번호(0부터).
fn col_of(cell_ref: &str) -> Option<usize> {
    let letters: String = cell_ref.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    if letters.is_empty() {
        return None;
    }
    let mut n = 0usize;
    for c in letters.chars() {
        n = n * 26 + (c.to_ascii_uppercase() as usize - 'A' as usize + 1);
    }
    Some(n - 1)
}

fn shared_strings(xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let (mut in_si, mut in_t, mut in_rph) = (false, false, false);
    xml_walk(xml, |ev| {
        match ev {
            Ev::Open("si", _, false) => {
                in_si = true;
                cur.clear();
            }
            Ev::Close("si") => {
                in_si = false;
                out.push(std::mem::take(&mut cur));
            }
            Ev::Open("rPh", _, false) => in_rph = true,
            Ev::Close("rPh") => in_rph = false,
            Ev::Open("t", _, closed) if in_si => in_t = !closed,
            Ev::Close("t") => in_t = false,
            Ev::Text(s) if in_t && !in_rph => cur.push_str(&unescape(s)),
            _ => {}
        }
        true
    });
    out
}

/// 시트 순서와 이름 — workbook.xml 의 `<sheet name r:id>` 를 rels 로 파일에 잇는다. 못 이으면 sheetN 번호순.
fn sheet_list<R: Read + Seek>(zip: &mut zip::ZipArchive<R>) -> Result<Vec<(String, String)>, OfficeError> {
    let mut rels = Vec::new();
    if let Some(xml) = read_entry(zip, "xl/_rels/workbook.xml.rels")? {
        xml_walk(&xml, |ev| {
            if let Ev::Open("Relationship", a, _) = ev {
                if let (Some(id), Some(target)) = (attr(a, "Id"), attr(a, "Target")) {
                    let t = target.trim_start_matches('/');
                    let path = if t.starts_with("xl/") { t.to_string() } else { format!("xl/{t}") };
                    rels.push((id, path));
                }
            }
            true
        });
    }
    let mut sheets = Vec::new();
    if let Some(xml) = read_entry(zip, "xl/workbook.xml")? {
        xml_walk(&xml, |ev| {
            if let Ev::Open("sheet", a, _) = ev {
                let name = attr(a, "name").unwrap_or_default();
                if let Some(path) = attr(a, "r:id").and_then(|id| rels.iter().find(|(r, _)| *r == id).map(|(_, p)| p.clone())) {
                    sheets.push((name, path));
                }
            }
            true
        });
    }
    if sheets.is_empty() {
        sheets = numbered(zip, "xl/worksheets/sheet").into_iter().map(|(k, p)| (format!("시트{k}"), p)).collect();
    }
    Ok(sheets)
}

fn xlsx<R: Read + Seek>(zip: &mut zip::ZipArchive<R>, sink: &mut Sink) -> Result<(), OfficeError> {
    let sheets = sheet_list(zip)?;
    if sheets.is_empty() {
        return Err(OfficeError::Encrypted("시트(xl/worksheets)가 없습니다 — DRM 으로 암호화된 것으로 보입니다".into()));
    }
    let strings = read_entry(zip, "xl/sharedStrings.xml")?.map(|x| shared_strings(&x)).unwrap_or_default();
    for (name, path) in sheets {
        let Some(xml) = read_entry(zip, &path)? else { continue };
        sink.newline();
        sink.push(&format!("## 시트: {name}\n"));
        let mut row: Vec<String> = Vec::new();
        let mut rows = 0usize;
        let mut cell_col: Option<usize> = None;
        let mut cell_type = String::new();
        let mut val = String::new();
        let (mut in_v, mut in_t) = (false, false);
        xml_walk(&xml, |ev| {
            match ev {
                Ev::Open("row", _, false) => row.clear(),
                Ev::Close("row") => {
                    while row.last().is_some_and(|c| c.is_empty()) {
                        row.pop();
                    }
                    if !row.is_empty() {
                        sink.push(&row.join("\t"));
                        sink.push("\n");
                        rows += 1;
                    }
                    row.clear();
                }
                Ev::Open("c", a, closed) => {
                    cell_col = attr(a, "r").and_then(|r| col_of(&r));
                    cell_type = attr(a, "t").unwrap_or_default();
                    val.clear();
                    if closed {
                        cell_col = None;
                    }
                }
                Ev::Open("v", _, false) => in_v = true,
                Ev::Close("v") => in_v = false,
                Ev::Open("t", _, false) => in_t = true,
                Ev::Close("t") => in_t = false,
                Ev::Text(s) if in_v || in_t => val.push_str(&unescape(s)),
                Ev::Close("c") => {
                    let text = match cell_type.as_str() {
                        "s" => val.trim().parse::<usize>().ok().and_then(|k| strings.get(k).cloned()).unwrap_or_default(),
                        "b" => (if val.trim() == "1" { "TRUE" } else { "FALSE" }).to_string(),
                        _ => val.clone(),
                    };
                    let text = text.replace(['\t', '\n', '\r'], " ");
                    let col = cell_col.unwrap_or(row.len());
                    if col < SHEET_COLS {
                        while row.len() < col {
                            row.push(String::new());
                        }
                        if row.len() == col {
                            row.push(text);
                        }
                    }
                    cell_col = None;
                }
                _ => {}
            }
            !sink.full && rows < SHEET_ROWS
        });
        if rows >= SHEET_ROWS {
            sink.push(&format!("…(행이 많아 앞 {SHEET_ROWS}행만)\n"));
        }
        if sink.full {
            break;
        }
    }
    Ok(())
}

/// Office · hwpx 문서의 글. `cap` 은 꺼낼 글자 수 상한.
pub fn office_text<R: Read + Seek>(reader: R, ext: &str, cap: usize) -> Result<OfficeText, OfficeError> {
    let mut zip = zip::ZipArchive::new(reader)
        .map_err(|_| OfficeError::Encrypted(format!("{} 구조로 열리지 않습니다 — DRM 으로 암호화된 것으로 보입니다", office_label(ext))))?;
    let ooxml = ext != "hwpx";
    if ooxml && zip.index_for_name("[Content_Types].xml").is_none() {
        return Err(OfficeError::Encrypted(format!("{} 구조가 아닙니다 — DRM 으로 암호화된 것으로 보입니다", office_label(ext))));
    }
    if ooxml && zip.index_for_name("EncryptedPackage").is_some() {
        return Err(OfficeError::Encrypted("암호화된 문서입니다(EncryptedPackage)".into()));
    }
    let mut sink = Sink::new(cap);
    match ext {
        "docx" | "docm" => docx(&mut zip, &mut sink)?,
        "pptx" | "pptm" => pptx(&mut zip, &mut sink)?,
        "xlsx" | "xlsm" => xlsx(&mut zip, &mut sink)?,
        "hwpx" => hwpx(&mut zip, &mut sink)?,
        _ => return Err(OfficeError::Bad(format!("글을 꺼내지 않는 형식입니다: {ext}"))),
    }
    let text = sink.out.trim().to_string();
    Ok(OfficeText { text, truncated: sink.full })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    fn zip_of(files: &[(&str, &str)]) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut w = zip::ZipWriter::new(&mut buf);
            let opt = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            for (name, body) in files {
                w.start_file(*name, opt).unwrap();
                w.write_all(body.as_bytes()).unwrap();
            }
            w.finish().unwrap();
        }
        buf.into_inner()
    }

    const CT: (&str, &str) = ("[Content_Types].xml", "<?xml version=\"1.0\"?><Types/>");

    #[test]
    fn docx_paragraphs_tables_and_entities() {
        let doc = r#"<?xml version="1.0" encoding="UTF-8"?><w:document><w:body>
<w:p><w:r><w:t>배포 </w:t></w:r><w:r><w:t xml:space="preserve">절차 &amp; 일정</w:t></w:r></w:p>
<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>1단계</w:t><w:tab/><w:t>접속</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>항목</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>값 &#50;&#x30;</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>"#;
        let bytes = zip_of(&[CT, ("word/document.xml", doc)]);
        let t = office_text(Cursor::new(bytes), "docx", 10_000).unwrap();
        assert!(t.text.contains("배포 절차 & 일정"), "{}", t.text);
        assert!(t.text.contains("1단계\t접속"), "{}", t.text);
        assert!(t.text.contains("항목") && t.text.contains("| 값 20"), "{}", t.text);
        assert!(!t.truncated);
    }

    #[test]
    fn pptx_slides_in_number_order() {
        let s = |x: &str| format!("<p:sld><a:p><a:r><a:t>{x}</a:t></a:r></a:p></p:sld>");
        let (s1, s2, s10) = (s("첫 장"), s("둘째"), s("열째"));
        let bytes = zip_of(&[CT, ("ppt/slides/slide10.xml", &s10), ("ppt/slides/slide2.xml", &s2), ("ppt/slides/slide1.xml", &s1)]);
        let t = office_text(Cursor::new(bytes), "pptx", 10_000).unwrap().text;
        let (a, b, c) = (t.find("첫 장").unwrap(), t.find("둘째").unwrap(), t.find("열째").unwrap());
        assert!(a < b && b < c, "{t}");
        assert!(t.contains("## 슬라이드 10"));
    }

    #[test]
    fn xlsx_sheets_shared_strings_and_gaps() {
        let wb = r#"<workbook><sheets><sheet name="요약" sheetId="1" r:id="rId1"/><sheet name="상세" sheetId="2" r:id="rId2"/></sheets></workbook>"#;
        let rels = r#"<Relationships><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#;
        let ss = r#"<sst><si><t>이름</t></si><si><r><t>수</t></r><r><t>량</t></r><rPh><t>x</t></rPh></si></sst>"#;
        let s1 = r#"<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>사과</t></is></c><c r="C2"><v>3</v></c></row></sheetData></worksheet>"#;
        let s2 = r#"<worksheet><sheetData><row r="1"><c r="B1" t="b"><v>1</v></c></row></sheetData></worksheet>"#;
        let bytes = zip_of(&[CT, ("xl/workbook.xml", wb), ("xl/_rels/workbook.xml.rels", rels), ("xl/sharedStrings.xml", ss), ("xl/worksheets/sheet1.xml", s1), ("xl/worksheets/sheet2.xml", s2)]);
        let t = office_text(Cursor::new(bytes), "xlsx", 10_000).unwrap().text;
        assert!(t.contains("## 시트: 요약\n이름\t\t수량\n사과\t\t3"), "{t}");
        assert!(t.contains("## 시트: 상세\n\tTRUE"), "{t}");
        assert!(t.find("요약").unwrap() < t.find("상세").unwrap());
    }

    #[test]
    fn hwpx_sections() {
        let sec = r#"<hs:sec><hp:p><hp:run><hp:t>한글 본문</hp:t></hp:run></hp:p><hp:p><hp:run><hp:t>둘째 줄</hp:t></hp:run></hp:p></hs:sec>"#;
        let bytes = zip_of(&[("mimetype", "application/hwp+zip"), ("Contents/section0.xml", sec)]);
        let t = office_text(Cursor::new(bytes), "hwpx", 10_000).unwrap().text;
        assert_eq!(t, "한글 본문\n둘째 줄");
    }

    #[test]
    fn cap_truncates() {
        let doc = format!("<w:document><w:p><w:r><w:t>{}</w:t></w:r></w:p></w:document>", "가".repeat(500));
        let bytes = zip_of(&[CT, ("word/document.xml", &doc)]);
        let t = office_text(Cursor::new(bytes), "docx", 100).unwrap();
        assert!(t.truncated);
        assert_eq!(t.text.chars().count(), 100);
    }

    #[test]
    fn broken_or_wrapped_documents_read_as_encrypted() {
        // zip 이지만 Office 구조가 아니다.
        let bytes = zip_of(&[("payload.bin", "x")]);
        assert!(matches!(office_text(Cursor::new(bytes), "docx", 100), Err(OfficeError::Encrypted(_))));
        // zip 이 아니다.
        assert!(matches!(office_text(Cursor::new(b"SCDSA002....".to_vec()), "xlsx", 100), Err(OfficeError::Encrypted(_))));
    }

    #[test]
    fn drm_detection() {
        // SoftCamp 머리.
        let r = detect_drm(b"SCDSA002\x00\x00\x01\x02binary", "docx", false).unwrap();
        assert!(r.contains("SoftCamp"), "{r}");
        // 글 파일에 붙은 머리도.
        assert!(detect_drm(b"<## NASCA DRM FILE - VER1.00 ##>....", "txt", true).unwrap().contains("NASCA"));
        // OLE 로 감싼 docx — 암호 · IRM.
        let mut ole = OLE_MAGIC.to_vec();
        ole.extend_from_slice(&[0u8; 100]);
        assert!(detect_drm(&ole, "docx", false).unwrap().contains("보호된 문서"));
        // zip 이 아닌 pptx.
        assert!(detect_drm(b"\x01\x02\x03garbage", "pptx", false).is_some());
        // 정상 docx · 정상 글 · 한글 글 · UTF-16 BOM 은 통과.
        assert!(detect_drm(b"PK\x03\x04rest", "docx", false).is_none());
        assert!(detect_drm("배포 절차\n1. 접속".as_bytes(), "md", true).is_none());
        assert!(detect_drm(&[0xFF, 0xFE, 0x48, 0x00, 0x69, 0x00], "txt", true).is_none());
        // 바이너리 글 파일.
        let mut bin = vec![0u8; 200];
        bin.extend_from_slice(b"abc");
        assert!(detect_drm(&bin, "txt", true).unwrap().contains("글자로 읽히지"));
        // 본문 뒤쪽에 회사 이름이 나오는 글은 거르지 않는다.
        let note = format!("{}\nFasoo DRM 도입 검토 메모", "회의록 ".repeat(20));
        assert!(detect_drm(note.as_bytes(), "md", true).is_none());
        // 그림 · PDF 는 머리 표식만.
        assert!(detect_drm(b"%PDF-1.7", "pdf", false).is_none());
    }

    #[test]
    fn xml_walk_and_attrs() {
        let mut seen = Vec::new();
        xml_walk(r#"<?xml?><!-- c --><a x="1" r:id='rId2'>t<![CDATA[<raw>]]><b/></a>"#, |e| {
            seen.push(format!("{e:?}"));
            true
        });
        assert_eq!(seen.len(), 5, "{seen:?}");
        assert!(seen[2].contains("<raw>"));
        assert_eq!(attr(r#" r="B2" t="s""#, "r").as_deref(), Some("B2"));
        assert_eq!(attr(r#" r:id="rId1" r="A1""#, "r").as_deref(), Some("A1"));
        assert_eq!(attr(r#" name="a &amp; b""#, "name").as_deref(), Some("a & b"));
        assert_eq!(unescape("x &unknown; &#44608; &lt;"), "x &unknown; 김 <");
        assert_eq!(col_of("AA10"), Some(26));
    }
}
