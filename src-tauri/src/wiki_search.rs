//! 위키 로컬 검색 — 네트워크 · AI 없이 즉시.
//!
//! **BM25F**(필드 가중 BM25) 위에 질의 문법 · 하이라이트를 얹었다. 현대 LLM Wiki 구현들(Synthadoc · llm-wiki-engine
//! · lorewiki)이 공통으로 쓰는 "작은 위키에는 BM25 가 충분하다 — 벡터는 수천 쪽부터" 를 따른다.
//!
//! * 토큰: `recommend::tokens`(영문 · 숫자 단어 + 한글 바이그램). 영문 · 숫자 토큰은 **접두 일치**도 본다
//!   (`test1` → `test1.com` 의 `test1`, `deplo` → `deploy`) — 치는 중인 단어가 바로 잡히게.
//! * 필드 가중: 제목 3 · 요약 2 · 태그 2 · 소제목 1.5 · 본문 1. 길이 정규화(b = 0.75, k1 = 1.2)는 본문 길이로 —
//!   긴 소스 페이지가 짧은 절차 페이지를 밀어내지 않게.
//! * 가산: 들어오는 링크(많이 참조되는 페이지)와 최근 갱신을 조금.
//! * 질의 문법(`syntax`): `"정확한 구"`(그 구가 있어야 한다) · `-제외어` · `kind:절차` · `tag:dns` ·
//!   `since:2026-11`(갱신이 그 뒤). AI 파이프라인은 자연어 질문을 그대로 넣으므로 문법을 끈다.
//! * 결과마다 일치한 줄을 최대 3개, 일치 구간을 나눈 조각(`parts`)으로 돌려준다 — 화면이 하이라이트한다.
//!   글자 오프셋 대신 조각으로 주는 것은 Rust(UTF-8)와 JS(UTF-16)의 인덱스가 다르기 때문이다.
//!
//! 토큰화는 내용 해시로 캐시한다 — 글자 하나 칠 때마다 모든 페이지를 다시 쪼개지 않는다.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::frontmatter::Doc;
use crate::wiki::{load_pages, PageMeta};

const K1: f64 = 1.2;
const B: f64 = 0.75;
const W_TITLE: f64 = 3.0;
const W_SUMMARY: f64 = 2.0;
const W_TAGS: f64 = 2.0;
const W_HEAD: f64 = 1.5;
const W_BODY: f64 = 1.0;
/// 접두 일치는 정확한 일치의 이만큼.
const PREFIX_WEIGHT: f64 = 0.5;
const MAX_LINES: usize = 3;
const LINE_WINDOW: usize = 140;

/// 일치한 줄의 조각 — `(글, 일치인가)`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Part(pub String, pub bool);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiHit {
    pub path: String,
    pub stem: String,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub score: f64,
    /// 첫 일치 줄(조각을 이은 글) — 예전 호출부 · AI 프롬프트가 쓴다.
    pub snippet: String,
    /// 일치한 줄들(최대 3) — 화면이 하이라이트한다.
    pub lines: Vec<Vec<Part>>,
    pub tags: Vec<String>,
    pub updated: String,
}

/// 질의 — 문법을 풀어 둔 것.
#[derive(Debug, Default, PartialEq)]
pub struct Query {
    /// 점수를 매길 낱말(구 포함).
    pub words: Vec<String>,
    /// 반드시 있어야 하는 구(소문자).
    pub phrases: Vec<String>,
    pub exclude: Vec<String>,
    pub kinds: Vec<String>,
    pub tags: Vec<String>,
    pub since: Option<String>,
}

/// `kind:` 값 → 유형. 화면 이름(한글)도 받는다.
fn kind_alias(v: &str) -> Option<&'static str> {
    let v = v.trim().to_lowercase();
    Some(match v.as_str() {
        "procedure" | "절차" => "procedure",
        "topic" | "주제" => "topic",
        "entity" | "시스템" | "도구" | "시스템·도구" => "entity",
        "source" | "소스" | "업무" | "업무소스" => "source",
        "answer" | "답변" | "질의" => "answer",
        "ledger" | "기록" | "대장" | "인라인" => "ledger",
        _ => return None,
    })
}

pub fn parse_query(q: &str, syntax: bool) -> Query {
    let mut out = Query::default();
    if !syntax {
        out.words = q.split_whitespace().map(|w| w.to_lowercase()).collect();
        return out;
    }
    let mut rest = String::new();
    let mut chars = q.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '"' {
            let phrase: String = chars.by_ref().take_while(|&x| x != '"').collect();
            let p = phrase.trim().to_lowercase();
            if !p.is_empty() {
                out.phrases.push(p.clone());
                out.words.push(p);
            }
        } else {
            rest.push(c);
        }
    }
    for w in rest.split_whitespace() {
        let lw = w.to_lowercase();
        if let Some(v) = lw.strip_prefix("kind:") {
            match kind_alias(v) {
                Some(k) => out.kinds.push(k.to_string()),
                None => out.words.push(lw.clone()),
            }
        } else if let Some(v) = lw.strip_prefix("tag:") {
            if !v.is_empty() {
                out.tags.push(v.trim_start_matches('#').to_string());
            }
        } else if let Some(v) = lw.strip_prefix("since:") {
            if !v.is_empty() {
                out.since = Some(v.to_string());
            }
        } else if let Some(v) = lw.strip_prefix('-') {
            // `->` 같은 기호는 제외어가 아니다 — 글자나 숫자로 시작할 때만.
            if v.chars().next().map(|c| c.is_alphanumeric()).unwrap_or(false) {
                out.exclude.push(v.to_string());
            } else {
                out.words.push(lw.clone());
            }
        } else {
            out.words.push(lw);
        }
    }
    out
}

/// 한 페이지를 쪼갠 것 — 내용 해시로 캐시한다.
struct Tokenized {
    title: HashMap<String, usize>,
    summary: HashMap<String, usize>,
    tags: HashMap<String, usize>,
    head: HashMap<String, usize>,
    body: HashMap<String, usize>,
    /// 본문 토큰 수(길이 정규화).
    len: usize,
    /// 본문의 줄(머리말 · 주석 · 빈 줄 제외, 마크다운 기호를 벗긴 것).
    lines: Vec<String>,
    /// 제목 · 요약 · 본문 소문자(구 · 제외어 확인).
    haystack: String,
}

fn counts(text: &str) -> HashMap<String, usize> {
    let mut m = HashMap::new();
    for t in crate::recommend::tokens(text) {
        *m.entry(t).or_insert(0) += 1;
    }
    m
}

fn plain_line(l: &str) -> String {
    let t = l.trim();
    let t = t.trim_start_matches('#').trim_start();
    let t = t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")).unwrap_or(t);
    t.replace("[[", "").replace("]]", "").replace("**", "").replace('`', "")
}

fn tokenize(meta: &PageMeta, text: &str) -> Tokenized {
    let body = Doc::parse(text).body;
    let mut heads = String::new();
    let mut lines = Vec::new();
    let mut in_fence = false;
    for l in body.lines() {
        let t = l.trim();
        if t.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if t.is_empty() || t.starts_with("<!--") || t == "---" {
            continue;
        }
        if !in_fence && t.starts_with('#') {
            heads.push_str(t.trim_start_matches('#'));
            heads.push('\n');
        }
        lines.push(plain_line(t));
    }
    let body_counts = counts(&body);
    let len = body_counts.values().sum();
    Tokenized {
        title: counts(&meta.title),
        summary: counts(&meta.summary),
        tags: counts(&meta.tags.join(" ")),
        head: counts(&heads),
        body: body_counts,
        len,
        haystack: format!("{}\n{}\n{}\n{}", meta.title, meta.summary, meta.tags.join(" "), body).to_lowercase(),
        lines,
    }
}

fn cache() -> &'static Mutex<HashMap<String, Arc<Tokenized>>> {
    static CACHE: std::sync::OnceLock<Mutex<HashMap<String, Arc<Tokenized>>>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn tokenized(meta: &PageMeta, text: &str) -> Arc<Tokenized> {
    let key = format!("{}|{}", meta.path, meta.hash);
    let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(t) = c.get(&key) {
        return t.clone();
    }
    // 오래된 판(같은 경로의 옛 해시)이 쌓이지 않게 크기가 커지면 비운다 — 위키가 수백 쪽이라 다시 쪼개도 싸다.
    if c.len() > 4000 {
        c.clear();
    }
    let t = Arc::new(tokenize(meta, text));
    c.insert(key, t.clone());
    t
}

/// 한 토큰의 필드 가중 빈도. 영문 · 숫자 토큰은 접두 일치도 센다.
fn weighted_tf(t: &str, d: &Tokenized) -> f64 {
    let ascii = t.chars().all(|c| c.is_ascii_alphanumeric());
    let tf = |m: &HashMap<String, usize>| -> f64 {
        let exact = *m.get(t).unwrap_or(&0) as f64;
        if exact > 0.0 || !ascii || t.chars().count() < 2 {
            return exact;
        }
        m.iter().filter(|(k, _)| k.len() > t.len() && k.starts_with(t)).map(|(_, v)| *v as f64).sum::<f64>()
            * PREFIX_WEIGHT
    };
    W_TITLE * tf(&d.title) + W_SUMMARY * tf(&d.summary) + W_TAGS * tf(&d.tags) + W_HEAD * tf(&d.head) + W_BODY * tf(&d.body)
}

/// 줄에서 낱말이 나온 구간을 조각으로 나눈다(대소문자 무시).
fn split_parts(line: &str, words: &[String]) -> (Vec<Part>, usize) {
    let lower: Vec<char> = line.to_lowercase().chars().collect();
    let chars: Vec<char> = line.chars().collect();
    // 소문자로 바꿔도 글자 수가 같을 때만 구간을 쓴다(대부분의 한글 · 영문). 다르면 하이라이트 없이.
    if lower.len() != chars.len() {
        return (vec![Part(line.to_string(), false)], 0);
    }
    let mut mark = vec![false; chars.len()];
    let mut hits = 0;
    for w in words {
        let wc: Vec<char> = w.chars().collect();
        if wc.is_empty() || wc.len() > lower.len() {
            continue;
        }
        let mut i = 0;
        while i + wc.len() <= lower.len() {
            if lower[i..i + wc.len()] == wc[..] {
                for m in mark.iter_mut().skip(i).take(wc.len()) {
                    *m = true;
                }
                hits += 1;
                i += wc.len();
            } else {
                i += 1;
            }
        }
    }
    let mut parts: Vec<Part> = Vec::new();
    for (c, m) in chars.iter().zip(mark.iter()) {
        match parts.last_mut() {
            Some(Part(s, pm)) if *pm == *m => s.push(*c),
            _ => parts.push(Part(c.to_string(), *m)),
        }
    }
    (parts, hits)
}

/// 긴 줄은 첫 일치 둘레로 자른다(앞뒤 `…`).
fn window(parts: Vec<Part>) -> Vec<Part> {
    let total: usize = parts.iter().map(|p| p.0.chars().count()).sum();
    if total <= LINE_WINDOW {
        return parts;
    }
    let mut offset = 0;
    let mut first = 0;
    for p in &parts {
        if p.1 {
            first = offset;
            break;
        }
        offset += p.0.chars().count();
    }
    let start = first.saturating_sub(LINE_WINDOW / 3);
    let end = (start + LINE_WINDOW).min(total);
    let mut out = Vec::new();
    let mut pos = 0;
    if start > 0 {
        out.push(Part("…".into(), false));
    }
    for Part(s, m) in parts {
        let n = s.chars().count();
        let (a, b) = (pos.max(start), (pos + n).min(end));
        if a < b {
            out.push(Part(s.chars().skip(a - pos).take(b - a).collect(), m));
        }
        pos += n;
    }
    if end < total {
        out.push(Part("…".into(), false));
    }
    out
}

/// 하이라이트할 낱말 — 질의의 낱말(2글자 이상)과 한글 바이그램.
fn highlight_words(q: &Query) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    for w in &q.words {
        if w.chars().count() >= 2 && !words.contains(w) {
            words.push(w.clone());
        }
    }
    words.sort_by_key(|w| std::cmp::Reverse(w.chars().count()));
    words
}

/// 들어오는 링크 수(소문자 stem 기준).
fn inbound(pages: &[(PageMeta, String)]) -> HashMap<String, usize> {
    let mut m = HashMap::new();
    for (p, _) in pages {
        for l in &p.links {
            let target = l.rsplit('/').next().unwrap_or(l).trim_end_matches(".md").to_lowercase();
            *m.entry(target).or_insert(0) += 1;
        }
    }
    m
}

pub fn search(root: &Path, query: &str, limit: usize, syntax: bool) -> Vec<WikiHit> {
    let q = parse_query(query, syntax);
    let filtered = !q.kinds.is_empty() || !q.tags.is_empty() || q.since.is_some() || !q.exclude.is_empty();
    let terms: Vec<String> = {
        let mut seen = HashSet::new();
        crate::recommend::tokens(&q.words.join(" ")).into_iter().filter(|t| seen.insert(t.clone())).collect()
    };
    if terms.is_empty() && !filtered {
        return Vec::new();
    }
    let pages = load_pages(root);
    let docs: Vec<Arc<Tokenized>> = pages.iter().map(|(m, t)| tokenized(m, t)).collect();
    let n = docs.len().max(1) as f64;
    let avg = (docs.iter().map(|d| d.len).sum::<usize>() as f64 / n).max(1.0);
    let df: HashMap<&String, f64> = terms
        .iter()
        .map(|t| (t, docs.iter().filter(|d| weighted_tf(t, d) > 0.0).count() as f64))
        .collect();
    let links = inbound(&pages);
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let recent_cut = (chrono::Local::now() - chrono::Duration::days(30)).format("%Y-%m-%d").to_string();
    let words = highlight_words(&q);

    let mut hits: Vec<WikiHit> = Vec::new();
    for ((meta, _), d) in pages.iter().zip(docs.iter()) {
        if !q.kinds.is_empty() && !q.kinds.contains(&meta.kind) {
            continue;
        }
        if !q.tags.is_empty() && !q.tags.iter().all(|t| meta.tags.iter().any(|x| x.to_lowercase().contains(t))) {
            continue;
        }
        if let Some(s) = &q.since {
            if meta.updated.as_str() < s.as_str() {
                continue;
            }
        }
        if q.exclude.iter().any(|x| d.haystack.contains(x.as_str())) {
            continue;
        }
        if !q.phrases.iter().all(|p| d.haystack.contains(p.as_str())) {
            continue;
        }
        let mut score = 0.0;
        for t in &terms {
            let tf = weighted_tf(t, d);
            if tf <= 0.0 {
                continue;
            }
            let dft = *df.get(t).unwrap_or(&0.0);
            let idf = (1.0 + (n - dft + 0.5) / (dft + 0.5)).ln();
            let norm = 1.0 - B + B * (d.len as f64 / avg);
            score += idf * (tf * (K1 + 1.0)) / (tf + K1 * norm);
        }
        if !terms.is_empty() && score <= 0.0 {
            continue;
        }
        score += q.phrases.len() as f64 * 1.5;
        let inbound = *links.get(&meta.stem.to_lowercase()).unwrap_or(&0) as f64;
        score *= 1.0 + 0.04 * inbound.min(10.0);
        if meta.updated.as_str() >= recent_cut.as_str() && meta.updated.as_str() <= today.as_str() {
            score *= 1.05;
        }

        // 일치가 많은 줄부터 최대 3줄.
        let mut scored: Vec<(usize, usize, Vec<Part>)> = d
            .lines
            .iter()
            .enumerate()
            .filter_map(|(i, l)| {
                let (parts, n) = split_parts(l, &words);
                (n > 0).then(|| (n, i, parts))
            })
            .collect();
        scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        let mut picked: Vec<(usize, Vec<Part>)> = scored.into_iter().take(MAX_LINES).map(|(_, i, p)| (i, window(p))).collect();
        picked.sort_by_key(|(i, _)| *i);
        let lines: Vec<Vec<Part>> = picked.into_iter().map(|(_, p)| p).collect();
        let snippet = lines
            .first()
            .map(|p| p.iter().map(|x| x.0.as_str()).collect::<String>())
            .unwrap_or_else(|| meta.summary.chars().take(120).collect());

        hits.push(WikiHit {
            path: meta.path.clone(),
            stem: meta.stem.clone(),
            kind: meta.kind.clone(),
            title: meta.title.clone(),
            summary: meta.summary.clone(),
            score: (score * 100.0).round() / 100.0,
            snippet,
            lines,
            tags: meta.tags.clone(),
            updated: meta.updated.clone(),
        });
    }
    if terms.is_empty() {
        // 거르기만 했다 — 최근 갱신 순.
        hits.sort_by(|a, b| b.updated.cmp(&a.updated));
    } else {
        hits.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    }
    hits.truncate(limit.max(1));
    hits
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_syntax_is_parsed_only_when_asked() {
        let q = parse_query(r#"DNS "test1.com 매핑" -폐기 kind:절차 tag:#infra since:2026-11 a->b"#, true);
        assert_eq!(q.phrases, vec!["test1.com 매핑"]);
        assert_eq!(q.exclude, vec!["폐기"]);
        assert_eq!(q.kinds, vec!["procedure"]);
        assert_eq!(q.tags, vec!["infra"]);
        assert_eq!(q.since.as_deref(), Some("2026-11"));
        assert!(q.words.contains(&"dns".to_string()) && q.words.contains(&"a->b".to_string()));
        let plain = parse_query(r#"QA "배포" -> kind:x"#, false);
        assert!(plain.phrases.is_empty() && plain.kinds.is_empty() && plain.exclude.is_empty());
    }

    #[test]
    fn parts_mark_matches_case_insensitively() {
        let (p, n) = split_parts("DNS 서버에 Test1.com 을 맵핑", &["test1".into(), "dns".into()]);
        assert_eq!(n, 2);
        assert_eq!(
            p,
            vec![Part("DNS".into(), true), Part(" 서버에 ".into(), false), Part("Test1".into(), true), Part(".com 을 맵핑".into(), false)]
        );
    }

    #[test]
    fn long_lines_are_windowed_around_the_first_match() {
        let line = format!("{}배포{}", "가".repeat(200), "나".repeat(200));
        let (p, _) = split_parts(&line, &["배포".into()]);
        let w = window(p);
        let text: String = w.iter().map(|x| x.0.as_str()).collect();
        assert!(text.starts_with('…') && text.ends_with('…'));
        assert!(w.iter().any(|x| x.1 && x.0 == "배포"));
        assert!(text.chars().count() <= LINE_WINDOW + 2);
    }
}
