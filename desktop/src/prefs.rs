//! 데스크톱 앱 상태 (위젯·바탕화면 메모의 위치·크기, 표시 방식). 데이터 폴더의 desktop.json에 저장.

use std::path::Path;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct WidgetGeom {
    /// 창 왼쪽 위 위치 (화면 물리 픽셀)
    pub x: Option<f64>,
    pub y: Option<f64>,
    /// 크기 (배율 적용 전 논리 픽셀 — 모니터 배율이 달라도 같은 크기로 보이게)
    pub w: f64,
    pub h: f64,
}

impl Default for WidgetGeom {
    fn default() -> Self {
        WidgetGeom { x: None, y: None, w: AGENDA_W, h: AGENDA_H }
    }
}

/// '일정' 위젯 기본 크기 (Apple 큰 위젯 비율)
pub const AGENDA_W: f64 = 360.0;
pub const AGENDA_H: f64 = 400.0;
/// '루틴' 위젯 기본 크기 (Apple 중간 위젯 비율)
pub const ROUTINES_W: f64 = 360.0;
pub const ROUTINES_H: f64 = 190.0;

fn routines_geom() -> WidgetGeom {
    WidgetGeom { x: None, y: None, w: ROUTINES_W, h: ROUTINES_H }
}

/// 바탕화면에 붙인 메모 하나 (메모 번호와 창 자리). 목록에 있으면 붙어 있는 것.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NotePlace {
    pub id: i64,
    /// 창 왼쪽 위 위치 (화면 물리 픽셀)
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    /// 크기 (논리 픽셀)
    #[serde(default = "note_w")]
    pub w: f64,
    #[serde(default = "note_h")]
    pub h: f64,
}

pub const NOTE_W: f64 = 250.0;
pub const NOTE_H: f64 = 230.0;
fn note_w() -> f64 {
    NOTE_W
}
fn note_h() -> f64 {
    NOTE_H
}
fn yes() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Prefs {
    /// '일정' 위젯 (0.5.0까지는 하나뿐이던 위젯 — 이름을 그대로 써서 옛 설정을 이어받는다)
    pub widget: WidgetGeom,
    pub widget_visible: bool,
    /// '루틴' 위젯 (0.6.0부터)
    #[serde(default = "routines_geom")]
    pub routines: WidgetGeom,
    #[serde(default = "yes")]
    pub routines_visible: bool,
    /// true: 항상 위, false: 바탕화면에 고정(다른 창 아래)
    pub on_top: bool,
    pub first_run: bool,
    /// 새 버전을 스스로 확인해 설치
    pub auto_update: bool,
    /// 바탕화면에 붙인 메모들
    pub notes: Vec<NotePlace>,
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs {
            widget: WidgetGeom::default(),
            widget_visible: true,
            routines: routines_geom(),
            routines_visible: true,
            on_top: false,
            first_run: true,
            auto_update: true,
            notes: Vec::new(),
        }
    }
}

impl Prefs {
    pub fn load(dir: &Path) -> Prefs {
        std::fs::read_to_string(dir.join("desktop.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        let tmp = dir.join("desktop.json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self).unwrap_or_default())?;
        std::fs::rename(tmp, dir.join("desktop.json"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_prefs_without_notes_still_load() {
        let p: Prefs = serde_json::from_str(r#"{"widget":{"x":10.0,"y":20.0,"w":340.0,"h":540.0},"on_top":true}"#).unwrap();
        assert!(p.on_top && p.notes.is_empty() && p.widget_visible);
        let p: Prefs = serde_json::from_str(r#"{"notes":[{"id":3},{"id":5,"x":100.0,"y":80.0,"w":300.0,"h":200.0}]}"#).unwrap();
        assert_eq!(p.notes.len(), 2);
        assert_eq!((p.notes[0].w, p.notes[0].h, p.notes[0].x), (NOTE_W, NOTE_H, None));
        assert_eq!((p.notes[1].id, p.notes[1].w), (5, 300.0));
    }

    #[test]
    fn old_prefs_get_a_routines_widget() {
        // 0.5.0의 desktop.json: 위젯 하나의 자리·크기는 그대로, 루틴 위젯은 기본값으로 보이게
        let p: Prefs = serde_json::from_str(r#"{"widget":{"x":10.0,"y":20.0,"w":340.0,"h":540.0},"widget_visible":false}"#).unwrap();
        assert_eq!((p.widget.w, p.widget.h, p.widget_visible), (340.0, 540.0, false));
        assert!(p.routines_visible);
        assert_eq!((p.routines.w, p.routines.h, p.routines.x), (ROUTINES_W, ROUTINES_H, None));
        let fresh = Prefs::default();
        assert_eq!((fresh.widget.w, fresh.widget.h), (AGENDA_W, AGENDA_H));
    }
}
