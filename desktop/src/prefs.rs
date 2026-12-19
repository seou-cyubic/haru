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

/// '일정' 위젯 기본 크기 (Apple 큰 위젯 비율). 0.6.2부터 달력이 커져서 높이 400 → 480
pub const AGENDA_W: f64 = 360.0;
pub const AGENDA_H: f64 = 480.0;
/// 0.6.0~0.6.1의 '일정' 위젯 기본 높이
const OLD_AGENDA_H: f64 = 400.0;
/// 처음 띄울 때 '일정' 위젯과 그 아래 '루틴' 위젯 사이 간격 (논리 픽셀)
pub const WIDGET_GAP: f64 = 16.0;
/// Windows에서 고를 수 있는 화면 배율
const SCALES: [f64; 12] = [1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0];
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
        let mut p: Prefs = std::fs::read_to_string(dir.join("desktop.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        p.upgrade();
        p
    }

    /// 지난 버전의 기본값이 그대로 남은 설정을 새 기본값으로 (사용자가 바꾼 값은 그대로 둔다)
    fn upgrade(&mut self) {
        // 0.6.2: '일정' 위젯의 달력이 커져서 기본 높이가 400 → 480.
        // 크기를 바꾼 적 없는 위젯만 늘리고, 그 바로 아래 기본 자리에 있던 '루틴' 위젯은 같이 내린다.
        let a = self.widget.clone();
        if (a.w - AGENDA_W).abs() >= 0.5 || (a.h - OLD_AGENDA_H).abs() >= 0.5 {
            return;
        }
        let grow = AGENDA_H - OLD_AGENDA_H;
        if let (Some(ax), Some(ay), Some(rx), Some(ry)) = (a.x, a.y, self.routines.x, self.routines.y) {
            // 위치는 물리 픽셀이라 화면 배율을 모른다: 기본 자리였다면 두 위젯 사이가 (400 + 16) × 배율
            let below = SCALES
                .iter()
                .find(|&&s| (rx - ax).abs() < 1.0 && (ry - ay - (OLD_AGENDA_H + WIDGET_GAP) * s).abs() <= 3.0);
            if let Some(s) = below {
                self.routines.y = Some(ry + (grow * s).round());
            }
        }
        self.widget.h = AGENDA_H;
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

    fn upgraded(json: &str) -> Prefs {
        let mut p: Prefs = serde_json::from_str(json).unwrap();
        p.upgrade();
        p
    }

    #[test]
    fn default_sized_agenda_widget_grows_for_the_bigger_calendar() {
        // 크기를 바꾸지 않은 0.6.1 위젯: 480으로, 바로 아래 루틴 위젯은 80 × 배율만큼 아래로
        let p = upgraded(r#"{"widget":{"x":1500.0,"y":28.0,"w":360.0,"h":400.0},"routines":{"x":1500.0,"y":444.0,"w":360.0,"h":190.0}}"#);
        assert_eq!((p.widget.h, p.routines.y), (AGENDA_H, Some(524.0)));
        // 125% 화면: 사이가 416 × 1.25 = 520
        let p = upgraded(r#"{"widget":{"x":1875.0,"y":35.0,"w":360.0,"h":400.0},"routines":{"x":1875.0,"y":555.0,"w":360.0,"h":190.0}}"#);
        assert_eq!((p.widget.h, p.routines.y), (AGENDA_H, Some(655.0)));
        // 루틴 위젯을 다른 곳으로 옮겼으면 위젯만 늘린다
        let p = upgraded(r#"{"widget":{"x":1500.0,"y":28.0,"w":360.0,"h":400.0},"routines":{"x":40.0,"y":300.0,"w":360.0,"h":190.0}}"#);
        assert_eq!((p.widget.h, p.routines.y), (AGENDA_H, Some(300.0)));
    }

    #[test]
    fn resized_agenda_widget_keeps_its_size() {
        let p = upgraded(r#"{"widget":{"x":1500.0,"y":28.0,"w":360.0,"h":520.0},"routines":{"x":1500.0,"y":564.0,"w":360.0,"h":190.0}}"#);
        assert_eq!((p.widget.h, p.routines.y), (520.0, Some(564.0)));
        let p = upgraded(r#"{"widget":{"x":1500.0,"y":28.0,"w":420.0,"h":400.0}}"#);
        assert_eq!((p.widget.w, p.widget.h), (420.0, 400.0));
        let p = upgraded(r#"{"widget":{"x":10.0,"y":20.0,"w":340.0,"h":540.0}}"#);
        assert_eq!((p.widget.w, p.widget.h), (340.0, 540.0));
    }
}
