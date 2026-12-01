//! Pure layer for the v3 computer-use screenshot options (region capture and
//! display selection): argument validation, display-list parsing and the exact
//! `screencapture` argv.
//!
//! Displays are enumerated through osascript's JavaScript (JXA) bridge:
//! `NSScreen.screens` for the active display IDs, `CGDisplayBounds` for each
//! one's rectangle in global (top-left origin) points. `system_profiler
//! SPDisplaysDataType` was the alternative, but it reports no display origins
//! — and without origins a display-relative region cannot be mapped to the
//! global rectangle `screencapture -R` expects. Like v2, the script source is
//! a constant system `osascript` call: zero new dependencies, and enumeration
//! needs no Screen Recording grant.
//!
//! Without `region` or `display` the capture stays the v1 full main screen and
//! nothing is enumerated. Nothing in this module runs a process: `plan_capture`
//! receives the runner, so tests cover validation, parsing, argv construction
//! and the platform guard without touching the real screen.

use serde::Deserialize;
use serde_json::{json, Value};

/// Same bounds as the TypeScript schema (`SCREEN_BOUNDS`).
pub(crate) const REGION_COORDINATE_MAX: i64 = 20_000;
pub(crate) const REGION_SIZE_MAX: i64 = 20_000;

/// Prints one line per active display: `id x y width height main(1|0)`.
const DISPLAYS_SCRIPT: &str = r#"ObjC.import("AppKit");
ObjC.import("CoreGraphics");
function run() {
  const main = $.CGMainDisplayID();
  const screens = $.NSScreen.screens;
  const lines = [];
  for (let i = 0; i < screens.count; i++) {
    const id = ObjC.unwrap(screens.objectAtIndex(i).deviceDescription.objectForKey("NSScreenNumber"));
    const b = $.CGDisplayBounds(id);
    lines.push([id, b.origin.x, b.origin.y, b.size.width, b.size.height, id === main ? 1 : 0].join(" "));
  }
  return lines.join("\n");
}"#;

/// A rectangle in points. As a request it is relative to the chosen display.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Region {
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DisplayTarget {
    Main,
    Id(u32),
}

/// One active display; `x`/`y` are its origin in global points.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Display {
    pub id: u32,
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
    pub main: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ScreenshotRequest {
    pub region: Option<Region>,
    pub display: Option<DisplayTarget>,
}

/// What to run and what to report: the `screencapture` argv plus the resolved
/// display, effective (clamped, display-relative) region and display list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CapturePlan {
    pub args: Vec<String>,
    pub display: Option<Display>,
    pub region: Option<Region>,
    pub displays: Vec<Display>,
}

/// `display` is a numeric display ID or the string `"main"`.
pub(crate) fn parse_display(value: &Value) -> Result<DisplayTarget, String> {
    match value {
        Value::String(name) if name == "main" => Ok(DisplayTarget::Main),
        Value::Number(number) => number
            .as_u64()
            .and_then(|id| u32::try_from(id).ok())
            .map(DisplayTarget::Id)
            .ok_or_else(|| format!("display must be a display ID or \"main\" (got {number})")),
        other => Err(format!(
            "display must be a display ID or \"main\" (got {other})"
        )),
    }
}

fn check_region(region: Region) -> Result<Region, String> {
    let Region {
        x,
        y,
        width,
        height,
    } = region;
    if !(0..=REGION_COORDINATE_MAX).contains(&x) || !(0..=REGION_COORDINATE_MAX).contains(&y) {
        return Err(format!(
            "region x/y must be within 0..={REGION_COORDINATE_MAX} (got {x}, {y})"
        ));
    }
    if !(1..=REGION_SIZE_MAX).contains(&width) || !(1..=REGION_SIZE_MAX).contains(&height) {
        return Err(format!(
            "region width/height must be within 1..={REGION_SIZE_MAX} (got {width}, {height})"
        ));
    }
    Ok(region)
}

impl ScreenshotRequest {
    pub(crate) fn new(region: Option<Region>, display: Option<&Value>) -> Result<Self, String> {
        Ok(Self {
            region: region.map(check_region).transpose()?,
            display: display.map(parse_display).transpose()?,
        })
    }

    /// v1 behaviour (full main screen, no enumeration) when nothing is set.
    pub(crate) fn needs_displays(&self) -> bool {
        self.region.is_some() || self.display.is_some()
    }
}

fn parse_number(field: &str, line: &str) -> Result<i64, String> {
    let value: f64 = field
        .parse()
        .map_err(|_| format!("unexpected display line: {line}"))?;
    if !value.is_finite() || value.abs() > 1e9 {
        return Err(format!("unexpected display line: {line}"));
    }
    Ok(value.round() as i64)
}

/// Parse the enumeration script's stdout. Exactly one display must be main.
pub(crate) fn parse_displays(output: &str) -> Result<Vec<Display>, String> {
    let mut displays = Vec::new();
    let bad = |line: &str| format!("unexpected display line: {line}");
    for line in output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let fields: Vec<&str> = line.split_whitespace().collect();
        let [id, x, y, width, height, main] = fields[..] else {
            return Err(bad(line));
        };
        let id = id.parse::<u32>().map_err(|_| bad(line))?;
        let (width, height) = (parse_number(width, line)?, parse_number(height, line)?);
        if width < 1 || height < 1 {
            return Err(bad(line));
        }
        displays.push(Display {
            id,
            x: parse_number(x, line)?,
            y: parse_number(y, line)?,
            width,
            height,
            main: match main {
                "1" => true,
                "0" => false,
                _ => return Err(bad(line)),
            },
        });
    }
    match displays.iter().filter(|display| display.main).count() {
        1 => Ok(displays),
        0 if displays.is_empty() => Err("no active displays found".into()),
        _ => Err("display list must contain exactly one main display".into()),
    }
}

fn display_ids(displays: &[Display]) -> String {
    let label = |d: &Display| format!("{}{}", d.id, if d.main { " (main)" } else { "" });
    displays.iter().map(label).collect::<Vec<_>>().join(", ")
}

/// Pick the display and map the request to a global rectangle. The region
/// origin must lie on the display; an extent past its edge is clamped.
pub(crate) fn resolve(
    request: &ScreenshotRequest,
    displays: &[Display],
) -> Result<(Display, Region, Region), String> {
    let display = match request.display.unwrap_or(DisplayTarget::Main) {
        DisplayTarget::Main => displays.iter().find(|display| display.main),
        DisplayTarget::Id(id) => displays.iter().find(|display| display.id == id),
    }
    .copied()
    .ok_or_else(|| {
        format!(
            "unknown display; active displays: {}",
            display_ids(displays)
        )
    })?;
    let local = match request.region {
        None => Region {
            x: 0,
            y: 0,
            width: display.width,
            height: display.height,
        },
        Some(region) => {
            if region.x >= display.width || region.y >= display.height {
                return Err(format!(
                    "region origin ({}, {}) is outside display {} ({}x{})",
                    region.x, region.y, display.id, display.width, display.height
                ));
            }
            Region {
                width: region.width.min(display.width - region.x),
                height: region.height.min(display.height - region.y),
                ..region
            }
        }
    };
    let global = Region {
        x: display.x + local.x,
        y: display.y + local.y,
        ..local
    };
    Ok((display, local, global))
}

/// The full enumeration `osascript` argv (constant source, no arguments).
pub(crate) fn display_list_args() -> Vec<String> {
    ["-l", "JavaScript", "-e", DISPLAYS_SCRIPT]
        .map(String::from)
        .to_vec()
}

/// The full `screencapture` argv; `rect` is in global points.
pub(crate) fn screencapture_args(rect: Option<Region>, path: &str) -> Vec<String> {
    let mut args: Vec<String> = ["-x", "-t", "png"].map(String::from).to_vec();
    if let Some(rect) = rect {
        args.push("-R".into());
        args.push(format!(
            "{},{},{},{}",
            rect.x, rect.y, rect.width, rect.height
        ));
    }
    args.push(path.into());
    args
}

/// Platform guard + planning: on macOS enumerate displays through `list`
/// (osascript in production, a fixture in tests) only when the request needs
/// them; elsewhere answer "not supported" without touching the runner.
pub(crate) fn plan_capture(
    request: &ScreenshotRequest,
    path: &str,
    list: impl FnOnce(&[String]) -> Result<String, String>,
) -> Result<CapturePlan, String> {
    if !cfg!(target_os = "macos") {
        let _ = list;
        return Err("computer use is not supported on this platform yet".into());
    }
    if !request.needs_displays() {
        return Ok(CapturePlan {
            args: screencapture_args(None, path),
            display: None,
            region: None,
            displays: Vec::new(),
        });
    }
    let output = list(&display_list_args())
        .map_err(|error| format!("display enumeration failed: {error}"))?;
    let displays = parse_displays(&output)?;
    let (display, local, global) = resolve(request, &displays)?;
    Ok(CapturePlan {
        args: screencapture_args(Some(global), path),
        display: Some(display),
        region: request.region.map(|_| local),
        displays,
    })
}

fn display_json(display: &Display) -> Value {
    json!({
        "id": display.id,
        "main": display.main,
        "x": display.x,
        "y": display.y,
        "width": display.width,
        "height": display.height,
    })
}

impl CapturePlan {
    /// Extra result fields beyond v1's path/width/height/bytes; empty for a
    /// v1-style capture so its result shape is unchanged.
    pub(crate) fn summary(&self) -> serde_json::Map<String, Value> {
        let mut fields = serde_json::Map::new();
        if let Some(display) = &self.display {
            fields.insert("display".into(), display_json(display));
            fields.insert(
                "displays".into(),
                Value::Array(self.displays.iter().map(display_json).collect()),
            );
        }
        if let Some(region) = &self.region {
            fields.insert(
                "region".into(),
                json!({
                    "x": region.x,
                    "y": region.y,
                    "width": region.width,
                    "height": region.height,
                }),
            );
        }
        fields
    }
}
