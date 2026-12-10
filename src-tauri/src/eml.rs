//! `.eml`(RFC 5322 메일 파일) 읽기 — 파일 학습(`wiki_files.rs`) · 업무 반영(`wiki.rs` `read_source`) · 보드의 요청
//! 검토(`review.rs`)가 함께 쓴다.
//!
//! MIME 해석(RFC 2047 머리글 · quoted-printable · base64 · multipart · 문자셋)은 `mail-parser` 에 맡긴다. 사내 메일은
//! EUC-KR(ks_c_5601-1987)이 흔해 `full_encoding` 으로 encoding_rs 를 켠다.
//!
//! 본문은 text/plain 을 우선하고, 없으면 HTML 을 글로 바꾼다(`body_text`). 이미지 파트는 바이트째로 꺼낸다 —
//! 요청 분석이 이미지 분석(FabriX I2T)에 보낸다. 학습 · 반영은 이미지를 보지 않고 이름만 적는다.

use mail_parser::{Address, MessageParser, MimeHeaders, PartType};

/// 메일 파일을 읽는 상한 — 첨부가 큰 메일도 본문은 읽게 넉넉히.
pub const EML_READ_LIMIT: u64 = 30 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct MailImage {
    /// 파일 이름(첨부 이름, 없으면 `image-N.<ext>`).
    pub name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
    /// 본문에 든 그림(cid 참조 · inline) — 따로 붙인 첨부와 가른다.
    pub inline: bool,
}

#[derive(Debug, Clone)]
pub struct MailAttachment {
    pub name: String,
    pub mime: String,
    pub size: usize,
}

#[derive(Debug, Clone, Default)]
pub struct Mail {
    pub subject: String,
    pub from: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    /// `YYYY-MM-DD HH:MM`(보낸 쪽 시간대 그대로).
    pub date: Option<String>,
    pub text: String,
    pub images: Vec<MailImage>,
    pub attachments: Vec<MailAttachment>,
}

/// 주소 하나 — 이름이 있으면 이름만(주소는 개인 연락처라 위키 · 프롬프트에 옮기지 않는다), 없으면 주소.
fn person(name: Option<&str>, address: Option<&str>) -> String {
    match (name.map(str::trim).filter(|s| !s.is_empty()), address.map(str::trim)) {
        (Some(n), _) => n.trim_matches('"').to_string(),
        (None, Some(a)) => a.to_string(),
        (None, None) => String::new(),
    }
}

fn people(a: Option<&Address>) -> Vec<String> {
    let Some(a) = a else { return Vec::new() };
    a.iter()
        .map(|x| person(x.name.as_deref(), x.address.as_deref()))
        .filter(|s| !s.is_empty())
        .collect()
}

fn image_ext(subtype: &str) -> &'static str {
    match subtype.to_ascii_lowercase().as_str() {
        "jpeg" | "jpg" | "pjpeg" => "jpg",
        "gif" => "gif",
        "webp" => "webp",
        "bmp" | "x-bmp" => "bmp",
        _ => "png",
    }
}

/// 줄끝을 맞추고 빈 줄이 셋 이상 이어지면 둘로 접는다(HTML 을 글로 바꾸면 빈 줄이 많이 남는다).
fn tidy(text: &str) -> String {
    let t = text.replace("\r\n", "\n").replace('\r', "\n").replace('\u{a0}', " ");
    let mut out = String::with_capacity(t.len());
    let mut blank = 0;
    for line in t.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        out.push_str(line);
        out.push('\n');
    }
    out.trim().to_string()
}

/// 메일 바이트 → `Mail`. 메일로 읽히지 않으면(머리글도 본문도 없다) `None`.
pub fn parse(bytes: &[u8]) -> Option<Mail> {
    let msg = MessageParser::default().parse(bytes)?;
    let mut text = String::new();
    for i in 0..msg.text_body_count() {
        if let Some(t) = msg.body_text(i) {
            let t = t.trim();
            if t.is_empty() {
                continue;
            }
            if !text.is_empty() {
                text.push_str("\n\n");
            }
            text.push_str(t);
        }
    }

    let mut images = Vec::new();
    let mut n = 0;
    for part in &msg.parts {
        let (bin, inline_kind) = match &part.body {
            PartType::Binary(b) => (b, false),
            PartType::InlineBinary(b) => (b, true),
            _ => continue,
        };
        let Some(ct) = part.content_type() else { continue };
        if !ct.ctype().eq_ignore_ascii_case("image") || bin.is_empty() {
            continue;
        }
        n += 1;
        let sub = ct.subtype().unwrap_or("png");
        let name = part
            .attachment_name()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("image-{n}.{}", image_ext(sub)));
        let inline = inline_kind
            || part.content_id().is_some()
            || part
                .content_disposition()
                .map(|cd| cd.ctype().eq_ignore_ascii_case("inline"))
                .unwrap_or(false);
        images.push(MailImage {
            name,
            mime: format!("image/{}", sub.to_ascii_lowercase()),
            bytes: bin.to_vec(),
            inline,
        });
    }

    let mut attachments = Vec::new();
    for part in msg.attachments() {
        let mime = part
            .content_type()
            .map(|ct| match ct.subtype() {
                Some(s) => format!("{}/{}", ct.ctype(), s),
                None => ct.ctype().to_string(),
            })
            .unwrap_or_default();
        if mime.to_ascii_lowercase().starts_with("image/") {
            continue; // 위의 이미지 목록에 있다
        }
        let name = match &part.body {
            PartType::Message(m) => format!("첨부 메일: {}", m.subject().unwrap_or("(제목 없음)")),
            _ => part
                .attachment_name()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "(이름 없는 첨부)".to_string()),
        };
        attachments.push(MailAttachment { name, mime, size: part.contents().len() });
    }

    let subject = msg.subject().unwrap_or("").trim().to_string();
    let from = msg
        .from()
        .and_then(|a| a.first())
        .map(|x| person(x.name.as_deref(), x.address.as_deref()))
        .unwrap_or_default();
    let date = msg.date().map(|d| format!("{:04}-{:02}-{:02} {:02}:{:02}", d.year, d.month, d.day, d.hour, d.minute));
    let mail = Mail {
        subject,
        from,
        to: people(msg.to()),
        cc: people(msg.cc()),
        date,
        text: tidy(&text),
        images,
        attachments,
    };
    if mail.subject.is_empty() && mail.text.is_empty() && mail.from.is_empty() && mail.images.is_empty() {
        return None;
    }
    Some(mail)
}

fn human(bytes: usize) -> String {
    crate::fsops::human_size(bytes as u64)
}

/// 위키 · 프롬프트에 싣는 글 — 머리 줄(제목 · 보낸 사람 · 받는 사람 · 날짜), 본문, 그림 · 첨부 이름.
pub fn to_text(m: &Mail) -> String {
    let mut s = String::new();
    s.push_str(&format!("제목: {}\n", if m.subject.is_empty() { "(제목 없음)" } else { &m.subject }));
    if !m.from.is_empty() {
        s.push_str(&format!("보낸 사람: {}\n", m.from));
    }
    if !m.to.is_empty() {
        s.push_str(&format!("받는 사람: {}\n", m.to.join(", ")));
    }
    if !m.cc.is_empty() {
        s.push_str(&format!("참조: {}\n", m.cc.join(", ")));
    }
    if let Some(d) = &m.date {
        s.push_str(&format!("날짜: {d}\n"));
    }
    s.push('\n');
    s.push_str(if m.text.is_empty() { "(본문 없음)" } else { &m.text });
    s.push('\n');
    if !m.images.is_empty() {
        s.push_str("\n## 메일의 그림\n\n");
        for i in &m.images {
            s.push_str(&format!("- {} ({}{})\n", i.name, human(i.bytes.len()), if i.inline { " · 본문" } else { "" }));
        }
    }
    if !m.attachments.is_empty() {
        s.push_str("\n## 첨부\n\n");
        for a in &m.attachments {
            s.push_str(&format!("- {} ({})\n", a.name, human(a.size)));
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG_1PX: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    #[test]
    fn plain_mail_with_encoded_korean_subject_and_qp_body() {
        // 제목은 RFC 2047(UTF-8 B), 본문은 quoted-printable UTF-8.
        let raw = "From: =?UTF-8?B?7ZmN6ri464+Z?= <hong@example.com>\r\n\
To: a@example.com, =?UTF-8?B?6rmA7LKg7IiY?= <kim@example.com>\r\n\
Subject: =?UTF-8?B?67Cw7Y+sIOyalOyyrQ==?=\r\n\
Date: Tue, 8 Dec 2026 09:30:00 +0900\r\n\
MIME-Version: 1.0\r\n\
Content-Type: text/plain; charset=utf-8\r\n\
Content-Transfer-Encoding: quoted-printable\r\n\
\r\n\
=EC=95=88=EB=85=95=ED=95=98=EC=84=B8=EC=9A=94.\r\n\
=EB=B0=B0=ED=8F=AC=20=EB=B6=80=ED=83=81=EB=93=9C=EB=A6=BD=EB=8B=88=EB=8B=A4.\r\n";
        let m = parse(raw.as_bytes()).expect("메일");
        assert_eq!(m.subject, "배포 요청");
        assert_eq!(m.from, "홍길동");
        assert_eq!(m.to, vec!["a@example.com".to_string(), "김철수".to_string()]);
        assert_eq!(m.date.as_deref(), Some("2026-12-08 09:30"));
        assert_eq!(m.text, "안녕하세요.\n배포 부탁드립니다.");
        let t = to_text(&m);
        assert!(t.starts_with("제목: 배포 요청\n보낸 사람: 홍길동\n"));
        assert!(!t.contains("hong@example.com"), "이름이 있으면 주소는 옮기지 않는다");
    }

    #[test]
    fn euc_kr_html_only_mail_becomes_text() {
        // "회의 안내" / "<p>내일 <b>10시</b></p>" 를 EUC-KR 로.
        let mut raw = b"Subject: =?ks_c_5601-1987?B?yLjAxyC+yLO7?=\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=ks_c_5601-1987\r\nContent-Transfer-Encoding: 8bit\r\n\r\n".to_vec();
        raw.extend_from_slice(b"<html><body><p>\xb3\xbb\xc0\xcf <b>10\xbd\xc3</b></p></body></html>\r\n");
        let m = parse(&raw).expect("메일");
        assert_eq!(m.subject, "회의 안내");
        assert!(m.text.contains("내일") && m.text.contains("10시"), "{:?}", m.text);
        assert!(!m.text.contains("<p>"));
    }

    #[test]
    fn inline_cid_image_and_attachment_are_separated() {
        let raw = format!(
            "Subject: test\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"MIX\"\r\n\r\n\
--MIX\r\nContent-Type: multipart/related; boundary=\"REL\"\r\n\r\n\
--REL\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>화면 <img src=\"cid:shot1\"></p>\r\n\
--REL\r\nContent-Type: image/png\r\nContent-ID: <shot1>\r\nContent-Transfer-Encoding: base64\r\n\r\n{PNG_1PX}\r\n\
--REL--\r\n\
--MIX\r\nContent-Type: application/pdf; name=\"spec.pdf\"\r\nContent-Disposition: attachment; filename=\"spec.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n\
--MIX\r\nContent-Type: image/jpeg; name=\"photo.jpg\"\r\nContent-Disposition: attachment; filename=\"photo.jpg\"\r\nContent-Transfer-Encoding: base64\r\n\r\n/9j/4AAQ\r\n\
--MIX--\r\n"
        );
        let m = parse(raw.as_bytes()).expect("메일");
        assert!(m.text.contains("화면"));
        assert_eq!(m.images.len(), 2, "{:?}", m.images.iter().map(|i| &i.name).collect::<Vec<_>>());
        let shot = m.images.iter().find(|i| i.mime == "image/png").unwrap();
        assert!(shot.inline);
        assert!(shot.bytes.starts_with(&[0x89, b'P', b'N', b'G']));
        assert!(shot.name.ends_with(".png"));
        let photo = m.images.iter().find(|i| i.name == "photo.jpg").unwrap();
        assert!(!photo.inline);
        assert_eq!(m.attachments.len(), 1);
        assert_eq!(m.attachments[0].name, "spec.pdf");
        let t = to_text(&m);
        assert!(t.contains("## 메일의 그림") && t.contains("## 첨부") && t.contains("spec.pdf"));
    }

    #[test]
    fn not_a_mail_is_none() {
        assert!(parse(b"").is_none());
    }
}
