use crate::store::{err, Result};
use tauri::{window::Color, Theme, WebviewWindow};

pub async fn apply(window: &WebviewWindow, dark: bool) -> Result<()> {
    let target = window.clone();
    let (done, finished) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            // Keep native theme changes and caption overrides in the same UI turn.
            let result = (|| -> Result<()> {
                target
                    .set_theme(Some(if dark { Theme::Dark } else { Theme::Light }))
                    .map_err(err)?;
                // Match --bg in style.css, including the backing surface on resize.
                let background = if dark { [25, 26, 39] } else { [252, 251, 254] };
                target
                    .set_background_color(Some(Color(
                        background[0],
                        background[1],
                        background[2],
                        255,
                    )))
                    .map_err(err)?;
                #[cfg(windows)]
                {
                    let hwnd = target.hwnd().map_err(err)?;
                    use windows_sys::Win32::Graphics::Dwm::{
                        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR,
                        DWMWA_TEXT_COLOR,
                    };
                    let text = if dark { [242, 239, 250] } else { [37, 30, 56] };
                    let border = if dark { [56, 57, 80] } else { [230, 225, 239] };
                    for (attribute, rgb) in [
                        (DWMWA_CAPTION_COLOR, background),
                        (DWMWA_TEXT_COLOR, text),
                        (DWMWA_BORDER_COLOR, border),
                    ] {
                        let color = u32::from(rgb[0])
                            | (u32::from(rgb[1]) << 8)
                            | (u32::from(rgb[2]) << 16);
                        // SAFETY: the live window handle is accessed on its UI thread;
                        // COLORREF is a u32 and remains valid for this synchronous call.
                        // These colors require Windows 11. Older Windows retains the
                        // light/dark native theme set above if DWM rejects an attribute.
                        unsafe {
                            let _ = DwmSetWindowAttribute(
                                hwnd.0 as _,
                                attribute as u32,
                                (&color as *const u32).cast(),
                                std::mem::size_of::<u32>() as u32,
                            );
                        }
                    }
                }
                Ok(())
            })();
            let _ = done.send(result);
        })
        .map_err(err)?;
    finished.await.map_err(err)?
}
