//! Every number text tracing can be tuned by, in one place.

/// How text is found and traced.
///
/// Sizes when cutting out letters are relative to the text's height, so the
/// same settings suit a card's name and its rules text at any resolution.
///
/// The sample card check in `card_text/mod.rs` takes overrides by name, to try
/// other values without rebuilding: `margin=0.8,corner=30`.
#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    // Finding text: PaddleOCR's detection model and its DB post-processing,
    // with PaddleOCR's own defaults.
    /// The image's longer side, in pixels, when the detection model looks at it.
    pub detection_size: f32,
    /// How sure the model must be that a pixel is text, from 0 to 1.
    pub text_threshold: f32,
    /// How sure, on average over a region, for the region to be kept.
    pub box_score: f32,
    /// How far each region is grown back out: by area x this / perimeter.
    pub unclip: f32,

    // Cutting a region's letters out of the image, by text height.
    /// Room left round the region's box, so letters and marks the box clips
    /// are cut out whole. Ink that runs out past it - frame lines, artwork -
    /// is left out. By the card's usual text height, or the region's if taller.
    pub margin: f32,
    /// How far round the box to look for the background's level. Kept close,
    /// so a small box - the power and toughness - is read against its own
    /// background, not the card's border beyond it.
    pub ring: f32,
    /// Patches of ink smaller than this x height² are specks, not letters.
    pub min_ink: f32,
    /// A region whose letters cover less of its box than this is taken for
    /// frame or artwork texture and not offered for tracing.
    pub min_coverage: f32,
    /// Holes in letters smaller than this x height² are filled in.
    pub max_hole: f32,
    /// Grey levels either side of the background's own that still count as
    /// background when splitting ink from it.
    pub background_spread: u8,
    /// Letters with thinner strokes than this many pixels are cut out
    /// enlarged - up to four times - so their outlines are traced finely.
    pub target_stroke: f32,

    // Centre lines, by the `centerline` crate. Distances in the cut-out's pixels.
    /// How far a letter's traced outline may be simplified.
    pub outline_tolerance: f32,
    /// The cosine of the angle to the outline below which a Voronoi edge is
    /// taken for a spike into a corner and dropped (the crate's own example
    /// uses 0.38, about 68°).
    pub spike_filter: f32,
    /// How far the centre line may be simplified.
    pub centreline_tolerance: f32,
    /// A branch of the centre line is dropped when every disc along it fits
    /// inside its junction's disc grown this many times - the scale axis
    /// transform. 1.5 drops the branches into square corners and keeps serifs.
    pub scale_axis: f32,

    // Pen paths, from the centre lines.
    /// A centre line turning at least this many degrees turns a corner there.
    pub corner: f32,
    /// Stretches of centre line straight for at least this many stroke
    /// widths are drawn as one straight line, anchors at each end. Shorter
    /// near-straight stretches - the middle of an S - stay part of a curve.
    pub min_straight: f32,
    /// Lines meeting at a junction within this many degrees of straight on
    /// are one stroke - a T's bar - so the pen lifts less.
    pub straight_through: f32,
}

impl Default for Settings {
    fn default() -> Settings {
        Settings {
            detection_size: 1920.0,
            text_threshold: 0.3,
            box_score: 0.6,
            unclip: 1.5,
            margin: 1.0,
            ring: 0.4,
            min_ink: 0.003,
            min_coverage: 0.03,
            max_hole: 0.002,
            background_spread: 8,
            target_stroke: 14.0,
            outline_tolerance: 0.75,
            spike_filter: 0.38,
            centreline_tolerance: 0.3,
            scale_axis: 1.5,
            corner: 35.0,
            min_straight: 2.0,
            straight_through: 40.0,
        }
    }
}

impl Settings {
    /// These settings with some changed, from text like `margin=0.5, corner=30`.
    /// For the sample card check, so only built for tests.
    #[cfg(test)]
    pub fn with_overrides(&self, overrides: &str) -> Result<Settings, String> {
        let mut settings = self.clone();
        for pair in overrides.split(',').map(str::trim).filter(|pair| !pair.is_empty()) {
            let (name, value) = pair
                .split_once('=')
                .ok_or_else(|| format!("\"{pair}\" should be name=value"))?;
            let number: f32 = value
                .trim()
                .parse()
                .map_err(|_| format!("\"{}\" is not a number", value.trim()))?;
            let field = match name.trim() {
                "detection_size" => &mut settings.detection_size,
                "text_threshold" => &mut settings.text_threshold,
                "box_score" => &mut settings.box_score,
                "unclip" => &mut settings.unclip,
                "margin" => &mut settings.margin,
                "ring" => &mut settings.ring,
                "min_ink" => &mut settings.min_ink,
                "min_coverage" => &mut settings.min_coverage,
                "max_hole" => &mut settings.max_hole,
                "background_spread" => {
                    settings.background_spread = number.clamp(0.0, 255.0) as u8;
                    continue;
                }
                "target_stroke" => &mut settings.target_stroke,
                "outline_tolerance" => &mut settings.outline_tolerance,
                "spike_filter" => &mut settings.spike_filter,
                "centreline_tolerance" => &mut settings.centreline_tolerance,
                "scale_axis" => &mut settings.scale_axis,
                "corner" => &mut settings.corner,
                "min_straight" => &mut settings.min_straight,
                "straight_through" => &mut settings.straight_through,
                other => return Err(format!("There is no setting called \"{other}\"")),
            };
            *field = number;
        }
        Ok(settings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overrides_change_only_the_settings_named() {
        let changed = Settings::default().with_overrides(" margin=0.5, corner = 30,background_spread=12 ").unwrap();
        assert_eq!(changed.margin, 0.5);
        assert_eq!(changed.corner, 30.0);
        assert_eq!(changed.background_spread, 12);
        assert_eq!(changed.unclip, Settings::default().unclip);
        assert_eq!(Settings::default().with_overrides("").unwrap(), Settings::default());
    }

    #[test]
    fn overrides_say_what_is_wrong_with_them() {
        assert!(Settings::default().with_overrides("margn=0.5").unwrap_err().contains("margn"));
        assert!(Settings::default().with_overrides("margin=wide").unwrap_err().contains("wide"));
        assert!(Settings::default().with_overrides("margin").is_err());
    }
}
