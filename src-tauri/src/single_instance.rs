// Chapter 只允许一个实例。
// Windows 上两个进程同时抢同一个 WebView2 数据目录，后开的那个会是一张白纸，
// 所以这里用一个命名互斥量做闸门：已经有人在跑，就把它的窗口抬到前面，然后自己退出。
// 全部用 Win32 原始接口，不引入新的 crate，避免为了这一件事重编整个 tauri 依赖树。
#![cfg(windows)]

use std::ffi::{c_void, OsStr};
use std::iter::once;
use std::os::windows::ffi::OsStrExt;

type Handle = *mut c_void;

const ERROR_ALREADY_EXISTS: u32 = 183;
const SW_RESTORE: i32 = 9;

#[link(name = "kernel32")]
extern "system" {
    fn CreateMutexW(attrs: *const c_void, initial_owner: i32, name: *const u16) -> Handle;
    fn GetLastError() -> u32;
}

#[link(name = "user32")]
extern "system" {
    fn FindWindowW(class: *const u16, title: *const u16) -> Handle;
    fn ShowWindow(hwnd: Handle, cmd: i32) -> i32;
    fn SetForegroundWindow(hwnd: Handle) -> i32;
}

fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(once(0)).collect()
}

/// 已有实例在跑：把它抬到最前，然后退出本进程。没有实例时直接返回，继续启动。
pub fn ensure_only_one() {
    unsafe {
        let name = wide("Local\\studio.xiaofang.chapter.instance");
        let guard = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        // 必须紧接着取最后一次错误码，中间不能插别的 Win32 调用
        let already = GetLastError() == ERROR_ALREADY_EXISTS;
        if guard.is_null() {
            return;
        }
        if !already {
            // 句柄故意不关：进程活着期间它就是那把锁，进程结束由系统释放
            return;
        }
        let title = wide("Chapter");
        let w = FindWindowW(std::ptr::null(), title.as_ptr());
        if !w.is_null() {
            ShowWindow(w, SW_RESTORE);
            SetForegroundWindow(w);
        }
        std::process::exit(0);
    }
}
