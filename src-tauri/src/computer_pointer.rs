//! Pure layer for the v2 computer-use pointer actions (scroll, double click,
//! right click, drag): argument validation and the exact `osascript` argv.
//!
//! System Events' `click at` only does a single left click, so these actions
//! post CoreGraphics events through osascript's JavaScript (JXA) bridge —
//! still the system `osascript`, still zero new dependencies. The script
//! sources are constants; every value travels as a positional argument (argv)
//! and is validated here first, so nothing model-generated is ever
//! interpolated into script code.
//!
//! Nothing in this module runs a process: `perform` receives the runner, so
//! tests exercise validation, command construction and the platform guard
//! without synthesizing a single real event.

use serde::Deserialize;
use serde_json::{json, Value};

/// Same bounds as the TypeScript schema (`SCREEN_BOUNDS`).
pub(crate) const COORDINATE_MAX: i64 = 20_000;
pub(crate) const SCROLL_AMOUNT_MAX: u32 = 50;
pub(crate) const DRAG_STEPS_DEFAULT: u32 = 20;
pub(crate) const DRAG_STEPS_MAX: u32 = 100;
pub(crate) const DRAG_DURATION_DEFAULT_MS: u32 = 300;
pub(crate) const DRAG_DURATION_MAX_MS: u32 = 5_000;

/// Shared JXA prelude: post one mouse event at a point with a click state.
/// Event types/fields are CoreGraphics constants (kCGEventLeftMouseDown = 1,
/// kCGMouseEventClickState = 1, kCGHIDEventTap = 0).
const MOUSE_PRELUDE: &str = r#"ObjC.import("CoreGraphics");
function post(type, x, y, button, clickState) {
  const event = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(x, y), button);
  $.CGEventSetIntegerValueField(event, 1, clickState);
  $.CGEventPost(0, event);
}"#;

/// argv: lines (positive = up). kCGScrollEventUnitLine = 1, one wheel.
const SCROLL_SCRIPT: &str = r#"ObjC.import("CoreGraphics");
function run(argv) {
  const event = $.CGEventCreateScrollWheelEvent2(null, 1, 1, Number(argv[0]), 0, 0);
  $.CGEventPost(0, event);
}"#;

/// argv: x, y. Left down/up twice; the second pair carries click state 2.
const DOUBLE_CLICK_BODY: &str = r#"function run(argv) {
  const x = Number(argv[0]), y = Number(argv[1]);
  post(5, x, y, 0, 0);
  post(1, x, y, 0, 1); post(2, x, y, 0, 1);
  post(1, x, y, 0, 2); post(2, x, y, 0, 2);
}"#;

/// argv: x, y. Right button down/up (kCGEventRightMouseDown = 3, button 1).
const RIGHT_CLICK_BODY: &str = r#"function run(argv) {
  const x = Number(argv[0]), y = Number(argv[1]);
  post(5, x, y, 1, 0);
  post(3, x, y, 1, 1); post(4, x, y, 1, 1);
}"#;

/// argv: fromX, fromY, toX, toY, steps, durationMs. Move → down → `steps`
/// linearly interpolated drag events spread over the duration → up.
const DRAG_BODY: &str = r#"function run(argv) {
  const [fx, fy, tx, ty, steps, durationMs] = argv.map(Number);
  post(5, fx, fy, 0, 0);
  post(1, fx, fy, 0, 1);
  for (let i = 1; i <= steps; i++) {
    delay(durationMs / steps / 1000);
    post(6, fx + ((tx - fx) * i) / steps, fy + ((ty - fy) * i) / steps, 0, 1);
  }
  post(2, tx, ty, 0, 1);
}"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Point {
    pub x: i64,
    pub y: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PointerAction {
    Scroll {
        up: bool,
        amount: u32,
    },
    DoubleClick(Point),
    RightClick(Point),
    Drag {
        from: Point,
        to: Point,
        steps: u32,
        duration_ms: u32,
    },
}

fn check_point(label: &str, x: i64, y: i64) -> Result<Point, String> {
    if !(0..=COORDINATE_MAX).contains(&x) || !(0..=COORDINATE_MAX).contains(&y) {
        return Err(format!(
            "{label} coordinates must be within 0..={COORDINATE_MAX} (got {x}, {y})"
        ));
    }
    Ok(Point { x, y })
}

fn check_range(label: &str, value: u32, min: u32, max: u32) -> Result<u32, String> {
    if value < min || value > max {
        return Err(format!(
            "{label} must be within {min}..={max} (got {value})"
        ));
    }
    Ok(value)
}

impl PointerAction {
    pub(crate) fn scroll(direction: &str, amount: u32) -> Result<Self, String> {
        let up = match direction {
            "up" => true,
            "down" => false,
            other => return Err(format!("scroll direction must be up or down (got {other})")),
        };
        let amount = check_range("scroll amount", amount, 1, SCROLL_AMOUNT_MAX)?;
        Ok(Self::Scroll { up, amount })
    }

    pub(crate) fn double_click(x: i64, y: i64) -> Result<Self, String> {
        Ok(Self::DoubleClick(check_point("double click", x, y)?))
    }

    pub(crate) fn right_click(x: i64, y: i64) -> Result<Self, String> {
        Ok(Self::RightClick(check_point("right click", x, y)?))
    }

    pub(crate) fn drag(
        from: (i64, i64),
        to: (i64, i64),
        steps: Option<u32>,
        duration_ms: Option<u32>,
    ) -> Result<Self, String> {
        Ok(Self::Drag {
            from: check_point("drag from", from.0, from.1)?,
            to: check_point("drag to", to.0, to.1)?,
            steps: check_range(
                "drag steps",
                steps.unwrap_or(DRAG_STEPS_DEFAULT),
                1,
                DRAG_STEPS_MAX,
            )?,
            duration_ms: check_range(
                "drag duration_ms",
                duration_ms.unwrap_or(DRAG_DURATION_DEFAULT_MS),
                0,
                DRAG_DURATION_MAX_MS,
            )?,
        })
    }

    /// The full `osascript` argv: constant script source, then validated
    /// values as positional arguments.
    pub(crate) fn osascript_args(&self) -> Vec<String> {
        let (script, values): (String, Vec<String>) = match self {
            Self::Scroll { up, amount } => {
                let lines = if *up {
                    i64::from(*amount)
                } else {
                    -i64::from(*amount)
                };
                (SCROLL_SCRIPT.to_string(), vec![lines.to_string()])
            }
            Self::DoubleClick(p) => (with_prelude(DOUBLE_CLICK_BODY), point_args(p)),
            Self::RightClick(p) => (with_prelude(RIGHT_CLICK_BODY), point_args(p)),
            Self::Drag {
                from,
                to,
                steps,
                duration_ms,
            } => {
                let mut values = point_args(from);
                values.extend(point_args(to));
                values.push(steps.to_string());
                values.push(duration_ms.to_string());
                (with_prelude(DRAG_BODY), values)
            }
        };
        let mut args = vec![
            "-l".to_string(),
            "JavaScript".to_string(),
            "-e".to_string(),
            script,
        ];
        args.extend(values);
        args
    }

    /// Tool result payload, in the shape of the v1 `computer_click` result.
    pub(crate) fn summary(&self) -> Value {
        match self {
            Self::Scroll { up, amount } => json!({
                "action": "scroll",
                "direction": if *up { "up" } else { "down" },
                "amount": amount,
            }),
            Self::DoubleClick(p) => json!({ "action": "double_click", "x": p.x, "y": p.y }),
            Self::RightClick(p) => json!({ "action": "right_click", "x": p.x, "y": p.y }),
            Self::Drag {
                from,
                to,
                steps,
                duration_ms,
            } => json!({
                "action": "drag",
                "from": { "x": from.x, "y": from.y },
                "to": { "x": to.x, "y": to.y },
                "steps": steps,
                "durationMs": duration_ms,
            }),
        }
    }
}

fn with_prelude(body: &str) -> String {
    format!("{MOUSE_PRELUDE}\n{body}")
}

fn point_args(point: &Point) -> Vec<String> {
    vec![point.x.to_string(), point.y.to_string()]
}

/// Platform guard + dispatch: on macOS hand the argv to `run` (osascript in
/// production, a recorder in tests); elsewhere answer "not supported" without
/// touching the runner.
pub(crate) fn perform(
    action: &PointerAction,
    run: impl FnOnce(&[String]) -> Result<String, String>,
) -> Result<Value, String> {
    if !cfg!(target_os = "macos") {
        let _ = run;
        return Err("computer use is not supported on this platform yet".into());
    }
    run(&action.osascript_args())?;
    Ok(action.summary())
}
