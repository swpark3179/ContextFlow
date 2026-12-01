//! 자식 프로세스 실행 헬퍼 — 프롬프트 폴더 열기(`prompts.rs`)가 쓴다.
//!
//! Windows 특이사항 두 가지를 여기서 흡수한다: `.cmd`/`.bat` shim 은 `cmd.exe` 로
//! 감싸야 하고, 콘솔 창이 깜빡이지 않도록 `CREATE_NO_WINDOW` 를 붙여야 한다.

use std::ffi::OsStr;
use std::process::Command;

#[cfg(windows)]
fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn no_window(_cmd: &mut Command) {}

/// 실행 파일 경로와 인자로 `Command` 를 만든다.
///
/// `.cmd`/`.bat` 은 `cmd.exe /d /s /c <path> <args>` 로 감싼다. Rust 표준 라이브러리의
/// *BatBadBut* 완화책이 배치 파일에 인자 전달을 거부하므로, 진짜 `.exe` 인 `cmd.exe` 를
/// 거쳐 우회한다. `/d` 는 AutoRun 생략, `/s /c` 는 나머지를 명령으로 실행.
///
/// **호출부는 항상 인자를 1개 이상 넘겨야 한다.** 뒤에 인자가 하나도 없으면 `/s` 의
/// "바깥 따옴표 제거" 규칙이 발동해 공백 포함 경로가 잘못 파싱된다.
pub fn command_for<S: AsRef<OsStr>>(path: &str, args: &[S]) -> Command {
    let lower = path.to_ascii_lowercase();
    let is_shim = lower.ends_with(".cmd") || lower.ends_with(".bat");
    let mut cmd = if is_shim {
        let mut c = Command::new("cmd.exe");
        c.arg("/d").arg("/s").arg("/c").arg(path);
        for a in args {
            c.arg(a);
        }
        c
    } else {
        let mut c = Command::new(path);
        for a in args {
            c.arg(a);
        }
        c
    };
    no_window(&mut cmd);
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shim_paths_route_through_cmd_exe() {
        let cmd = command_for("C:\\tools\\claude.cmd", &["--version"]);
        assert_eq!(cmd.get_program(), OsStr::new("cmd.exe"));
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, vec!["/d", "/s", "/c", "C:\\tools\\claude.cmd", "--version"]);
    }

    #[test]
    fn plain_paths_run_directly() {
        let cmd = command_for("/usr/bin/claude", &["--version"]);
        assert_eq!(cmd.get_program(), OsStr::new("/usr/bin/claude"));
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, vec!["--version"]);
    }
}
