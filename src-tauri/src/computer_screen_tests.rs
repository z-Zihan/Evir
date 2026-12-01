//! Tests for the v3 screenshot options: region/display validation, display
//! list parsing (fixture output from the enumeration script), argv
//! construction and the platform guard. No test here captures the screen —
//! `plan_capture` gets a fixture runner instead of osascript.

use crate::computer_screen::{
    display_list_args, parse_display, parse_displays, plan_capture, resolve, screencapture_args,
    Display, DisplayTarget, Region, ScreenshotRequest, REGION_COORDINATE_MAX, REGION_SIZE_MAX,
};
use serde_json::json;

/// Built-in Retina panel as main, a 4K external to its left (negative origin)
/// and a portrait display to its right, offset vertically.
const THREE_DISPLAYS: &str = "1 0 0 1512 982 1\n\
                              3 -1920 -98 1920 1080 0\n\
                              5 1512 -200.0 1080 1920 0\n";

const PATH: &str = "/tmp/shot.png";

fn region(x: i64, y: i64, width: i64, height: i64) -> Region {
    Region {
        x,
        y,
        width,
        height,
    }
}

fn request(region: Option<Region>, display: Option<serde_json::Value>) -> ScreenshotRequest {
    ScreenshotRequest::new(region, display.as_ref()).unwrap()
}

fn displays() -> Vec<Display> {
    parse_displays(THREE_DISPLAYS).unwrap()
}

#[test]
fn parses_the_enumeration_fixture() {
    let parsed = displays();
    assert_eq!(parsed.len(), 3);
    assert_eq!(
        parsed[0],
        Display {
            id: 1,
            x: 0,
            y: 0,
            width: 1512,
            height: 982,
            main: true
        }
    );
    assert_eq!(
        (parsed[1].x, parsed[1].y, parsed[1].main),
        (-1920, -98, false)
    );
    assert_eq!(
        (parsed[2].id, parsed[2].y, parsed[2].height),
        (5, -200, 1920)
    );
    // A single-display machine (the real output on a lone MacBook panel).
    assert_eq!(parse_displays("1 0 0 1512 982 1\n").unwrap().len(), 1);
}

#[test]
fn rejects_malformed_display_lists() {
    assert!(parse_displays("")
        .unwrap_err()
        .contains("no active displays"));
    assert!(parse_displays("1 0 0 1512 1").is_err());
    assert!(parse_displays("1 0 0 1512 982 1 extra").is_err());
    assert!(parse_displays("x 0 0 1512 982 1").is_err());
    assert!(parse_displays("1 0 0 0 982 1").is_err());
    assert!(parse_displays("1 0 0 NaN 982 1").is_err());
    assert!(parse_displays("1 0 0 1512 982 yes").is_err());
    assert!(parse_displays("1 0 0 1512 982 0")
        .unwrap_err()
        .contains("exactly one main"));
    assert!(parse_displays("1 0 0 1512 982 1\n2 0 0 800 600 1").is_err());
}

#[test]
fn display_accepts_ids_and_main_only() {
    assert_eq!(parse_display(&json!("main")), Ok(DisplayTarget::Main));
    assert_eq!(parse_display(&json!(3)), Ok(DisplayTarget::Id(3)));
    assert!(parse_display(&json!("Main")).is_err());
    assert!(parse_display(&json!(-1)).is_err());
    assert!(parse_display(&json!(1.5)).is_err());
    assert!(parse_display(&json!(u64::from(u32::MAX) + 1)).is_err());
    assert!(parse_display(&json!(null)).is_err());
}

#[test]
fn region_enforces_static_bounds() {
    assert!(ScreenshotRequest::new(Some(region(0, 0, 1, 1)), None).is_ok());
    let max = region(
        REGION_COORDINATE_MAX,
        REGION_COORDINATE_MAX,
        REGION_SIZE_MAX,
        REGION_SIZE_MAX,
    );
    assert!(ScreenshotRequest::new(Some(max), None).is_ok());
    for bad in [
        region(-1, 0, 10, 10),
        region(0, -1, 10, 10),
        region(REGION_COORDINATE_MAX + 1, 0, 10, 10),
        region(0, 0, 0, 10),
        region(0, 0, 10, 0),
        region(0, 0, REGION_SIZE_MAX + 1, 10),
    ] {
        assert!(ScreenshotRequest::new(Some(bad), None).is_err(), "{bad:?}");
    }
    assert!(serde_json::from_value::<Region>(
        json!({ "x": 0, "y": 0, "width": 1, "height": 1, "z": 1 })
    )
    .is_err());
}

#[test]
fn resolves_regions_relative_to_the_chosen_display() {
    let list = displays();
    // Main display: global equals local.
    let (display, local, global) =
        resolve(&request(Some(region(10, 20, 300, 200)), None), &list).unwrap();
    assert_eq!(display.id, 1);
    assert_eq!(local, region(10, 20, 300, 200));
    assert_eq!(global, region(10, 20, 300, 200));
    // Secondary display: offset by its (negative) origin.
    let (_, _, global) = resolve(
        &request(Some(region(10, 20, 300, 200)), Some(json!(3))),
        &list,
    )
    .unwrap();
    assert_eq!(global, region(-1910, -78, 300, 200));
    // Display without region: its whole rectangle.
    let (_, local, global) = resolve(&request(None, Some(json!(5))), &list).unwrap();
    assert_eq!(local, region(0, 0, 1080, 1920));
    assert_eq!(global, region(1512, -200, 1080, 1920));
}

#[test]
fn clamps_overflowing_extents_and_rejects_off_display_origins() {
    let list = displays();
    let (_, local, _) = resolve(&request(Some(region(1500, 900, 400, 400)), None), &list).unwrap();
    assert_eq!(local, region(1500, 900, 12, 82));
    let off = resolve(&request(Some(region(1512, 0, 10, 10)), None), &list);
    assert!(off.unwrap_err().contains("outside display 1"));
    // x=1100 fits the 1512-wide main display but not display 5 (1080 wide).
    assert!(resolve(
        &request(Some(region(1100, 0, 10, 10)), Some(json!(5))),
        &list
    )
    .is_err());
    let unknown = resolve(&request(None, Some(json!(9))), &list).unwrap_err();
    assert!(unknown.contains("1 (main), 3, 5"), "{unknown}");
}

#[test]
fn builds_screencapture_and_enumeration_argv() {
    assert_eq!(screencapture_args(None, PATH), ["-x", "-t", "png", PATH]);
    assert_eq!(
        screencapture_args(Some(region(-1910, -78, 300, 200)), PATH),
        ["-x", "-t", "png", "-R", "-1910,-78,300,200", PATH]
    );
    let list = display_list_args();
    assert_eq!(&list[..3], ["-l", "JavaScript", "-e"]);
    assert_eq!(list.len(), 4);
    assert!(list[3].contains("CGDisplayBounds"));
}

#[test]
fn v1_request_skips_enumeration_and_keeps_the_result_shape() {
    let plain = request(None, None);
    assert!(!plain.needs_displays());
    let mut called = false;
    let result = plan_capture(&plain, PATH, |_| {
        called = true;
        Ok(String::new())
    });
    if cfg!(target_os = "macos") {
        let plan = result.unwrap();
        assert_eq!(plan.args, screencapture_args(None, PATH));
        assert!(plan.summary().is_empty());
    } else {
        assert!(result
            .unwrap_err()
            .contains("not supported on this platform"));
    }
    assert!(!called);
}

#[test]
fn platform_guard_enumerates_only_on_macos() {
    let shot = request(Some(region(10, 20, 30, 40)), Some(json!(3)));
    let mut seen: Option<Vec<String>> = None;
    let result = plan_capture(&shot, PATH, |args| {
        seen = Some(args.to_vec());
        Ok(THREE_DISPLAYS.to_string())
    });
    if cfg!(target_os = "macos") {
        let plan = result.unwrap();
        assert_eq!(seen, Some(display_list_args()));
        assert_eq!(
            plan.args,
            ["-x", "-t", "png", "-R", "-1910,-78,30,40", PATH]
        );
        let summary = serde_json::Value::Object(plan.summary());
        assert_eq!(summary["display"]["id"], 3);
        assert_eq!(
            summary["region"],
            json!({ "x": 10, "y": 20, "width": 30, "height": 40 })
        );
        assert_eq!(summary["displays"].as_array().map(Vec::len), Some(3));
    } else {
        assert!(result
            .unwrap_err()
            .contains("not supported on this platform"));
        assert_eq!(seen, None);
    }
}

#[test]
fn enumeration_failures_surface_as_errors() {
    if !cfg!(target_os = "macos") {
        return;
    }
    let shot = request(None, Some(json!("main")));
    let failed = plan_capture(&shot, PATH, |_| Err("osascript failed".into()));
    assert_eq!(
        failed,
        Err("display enumeration failed: osascript failed".to_string())
    );
    let garbled = plan_capture(&shot, PATH, |_| Ok("not a display".into()));
    assert!(garbled.unwrap_err().contains("unexpected display line"));
}
