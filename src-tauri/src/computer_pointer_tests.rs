//! Tests for the v2 pointer actions: validation, osascript argv construction
//! and the platform guard. No test here posts a real event — `perform` gets a
//! recording runner instead of osascript.

use crate::computer_pointer::{
    perform, Point, PointerAction, COORDINATE_MAX, DRAG_DURATION_DEFAULT_MS, DRAG_DURATION_MAX_MS,
    DRAG_STEPS_DEFAULT, DRAG_STEPS_MAX, SCROLL_AMOUNT_MAX,
};
use serde_json::json;

fn values(action: &PointerAction) -> Vec<String> {
    // -l JavaScript -e <script> come first; positional values follow.
    action.osascript_args().split_off(4)
}

fn script(action: &PointerAction) -> String {
    action.osascript_args()[3].clone()
}

#[test]
fn scroll_validates_direction_and_amount() {
    assert_eq!(
        PointerAction::scroll("up", 3),
        Ok(PointerAction::Scroll {
            up: true,
            amount: 3
        })
    );
    assert!(PointerAction::scroll("down", SCROLL_AMOUNT_MAX).is_ok());
    assert!(PointerAction::scroll("left", 3)
        .unwrap_err()
        .contains("up or down"));
    assert!(PointerAction::scroll("Up", 3).is_err());
    assert!(PointerAction::scroll("up", 0).is_err());
    assert!(PointerAction::scroll("up", SCROLL_AMOUNT_MAX + 1).is_err());
}

#[test]
fn clicks_reject_out_of_range_coordinates() {
    assert!(PointerAction::double_click(0, COORDINATE_MAX).is_ok());
    assert!(PointerAction::right_click(COORDINATE_MAX, 0).is_ok());
    assert!(PointerAction::double_click(-1, 10).is_err());
    assert!(PointerAction::right_click(10, COORDINATE_MAX + 1).is_err());
}

#[test]
fn drag_applies_defaults_and_enforces_step_and_duration_caps() {
    assert_eq!(
        PointerAction::drag((1, 2), (3, 4), None, None),
        Ok(PointerAction::Drag {
            from: Point { x: 1, y: 2 },
            to: Point { x: 3, y: 4 },
            steps: DRAG_STEPS_DEFAULT,
            duration_ms: DRAG_DURATION_DEFAULT_MS,
        })
    );
    assert!(PointerAction::drag((1, 2), (3, 4), Some(DRAG_STEPS_MAX), Some(0)).is_ok());
    assert!(PointerAction::drag((1, 2), (3, 4), Some(0), None).is_err());
    assert!(PointerAction::drag((1, 2), (3, 4), Some(DRAG_STEPS_MAX + 1), None).is_err());
    let too_long = PointerAction::drag((1, 2), (3, 4), None, Some(DRAG_DURATION_MAX_MS + 1));
    assert!(too_long.unwrap_err().contains("duration_ms"));
    assert!(PointerAction::drag((-5, 2), (3, 4), None, None)
        .unwrap_err()
        .contains("from"));
    assert!(PointerAction::drag((1, 2), (3, 99_999), None, None)
        .unwrap_err()
        .contains("to"));
}

#[test]
fn builds_jxa_argv_with_values_as_positional_arguments() {
    let scroll_down = PointerAction::scroll("down", 5).unwrap();
    let args = scroll_down.osascript_args();
    assert_eq!(&args[..3], ["-l", "JavaScript", "-e"]);
    assert!(script(&scroll_down).contains("CGEventCreateScrollWheelEvent2"));
    assert_eq!(values(&scroll_down), ["-5"]);
    assert_eq!(values(&PointerAction::scroll("up", 2).unwrap()), ["2"]);

    let double = PointerAction::double_click(120, 340).unwrap();
    assert_eq!(values(&double), ["120", "340"]);
    assert!(script(&double).contains("post(1, x, y, 0, 2)"));

    let right = PointerAction::right_click(7, 8).unwrap();
    assert_eq!(values(&right), ["7", "8"]);
    assert!(script(&right).contains("post(3, x, y, 1, 1)"));

    let drag = PointerAction::drag((10, 20), (300, 400), Some(15), Some(600)).unwrap();
    assert_eq!(values(&drag), ["10", "20", "300", "400", "15", "600"]);
    assert!(script(&drag).contains("post(6,"));
}

#[test]
fn script_sources_are_constant_and_never_carry_values() {
    let a = PointerAction::drag((10, 20), (300, 400), Some(15), Some(600)).unwrap();
    let b = PointerAction::drag((11, 21), (301, 401), Some(16), Some(601)).unwrap();
    assert_eq!(script(&a), script(&b));
    assert_eq!(
        script(&PointerAction::double_click(1, 2).unwrap()),
        script(&PointerAction::double_click(3, 4).unwrap())
    );
    assert!(!script(&a).contains("300"));
}

#[test]
fn summaries_report_the_validated_action() {
    assert_eq!(
        PointerAction::scroll("down", 4).unwrap().summary(),
        json!({ "action": "scroll", "direction": "down", "amount": 4 })
    );
    assert_eq!(
        PointerAction::right_click(5, 6).unwrap().summary(),
        json!({ "action": "right_click", "x": 5, "y": 6 })
    );
    assert_eq!(
        PointerAction::drag((1, 2), (3, 4), None, None)
            .unwrap()
            .summary(),
        json!({
            "action": "drag",
            "from": { "x": 1, "y": 2 },
            "to": { "x": 3, "y": 4 },
            "steps": DRAG_STEPS_DEFAULT,
            "durationMs": DRAG_DURATION_DEFAULT_MS,
        })
    );
}

#[test]
fn platform_guard_runs_osascript_only_on_macos() {
    let action = PointerAction::double_click(120, 340).unwrap();
    let mut seen: Option<Vec<String>> = None;
    let result = perform(&action, |args| {
        seen = Some(args.to_vec());
        Ok(String::new())
    });
    if cfg!(target_os = "macos") {
        assert_eq!(result, Ok(action.summary()));
        assert_eq!(seen, Some(action.osascript_args()));
    } else {
        assert!(result
            .unwrap_err()
            .contains("not supported on this platform"));
        assert_eq!(seen, None);
    }
}

#[test]
fn runner_failures_surface_as_errors() {
    if !cfg!(target_os = "macos") {
        return;
    }
    let action = PointerAction::scroll("up", 1).unwrap();
    let result = perform(&action, |_| Err("osascript failed; Accessibility".into()));
    assert_eq!(result, Err("osascript failed; Accessibility".to_string()));
}

#[test]
fn drag_points_reject_unknown_fields() {
    let point: Point = serde_json::from_value(json!({ "x": 1, "y": 2 })).unwrap();
    assert_eq!(point, Point { x: 1, y: 2 });
    assert!(serde_json::from_value::<Point>(json!({ "x": 1, "y": 2, "z": 3 })).is_err());
}
