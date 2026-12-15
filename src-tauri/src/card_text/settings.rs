//! Every number text tracing can be tuned by, in one place.

/// How text is found and traced.
///
/// Sizes are relative - to a word's text height when cutting out its letters,
/// to the letters' stroke width or radius when tracing them - so the same
/// settings suit a card's name and its rules text, at any image resolution.
///
/// The sample card check in `card_text/mod.rs` takes overrides by name, to try
/// other values without rebuilding: `spur=1.8,corner=30`.
#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    // Finding words.
    /// How sure the detection model must be that a pixel is text, from 0 to
    /// 1. Lower finds faint or unusual lettering, and more that is not text.
    pub text_threshold: f32,
    /// Smallest box a word can have, in image pixels.
    pub min_word_area: f32,
    /// A word alone on its line and shorter than this, as a fraction of the
    /// card's typical text height, is taken for a speck of artwork and dropped.
    pub speck_height: f32,

    // Cutting a word's letters out of the image, by text height.
    /// Room left round the word's box, so letters and marks the box clips are
    /// cut out whole. Ink that runs out past it - frame lines, artwork - is
    /// left out. By the card's usual text height, or the word's if taller.
    pub margin: f32,
    /// How far round the box to look for the background's level. Kept close,
    /// so a small box - the power and toughness - is read against its own
    /// background, not the card's border beyond it.
    pub ring: f32,
    /// Patches of ink smaller than this x height² are specks, not letters.
    pub min_ink: f32,
    /// A found word whose letters cover less of its box than this is taken
    /// for frame or artwork texture and not offered for tracing.
    pub min_coverage: f32,
    /// Holes in letters smaller than this x height² are filled in.
    pub max_hole: f32,
    /// Grey levels either side of the background's own that still count as
    /// background when splitting ink from it.
    pub background_spread: u8,
    /// Letters with thinner strokes than this many pixels are cut out
    /// enlarged - up to four times - so their centre lines come out finer.
    pub target_stroke: f32,

    // Cleaning up the thinned lines. "Radius" is the stroke's half-width
    // where a line meets others; "width" the letters' usual stroke width.
    /// A dead end whose tip is no further than this many radii from its
    /// junction does not reach past the stroke's own edge: it is thinning
    /// reaching into a corner, not a serif, and is cut off.
    pub spur: f32,
    /// Pairs of prongs shorter than this many widths splayed off a stroke's
    /// end are cut off. 0 keeps serifs; about 1.7 removes them.
    pub fork: f32,
    /// Junctions closer than this many widths are merged into one.
    pub merge: f32,
    /// How far along a line to look, in widths, to tell which way it heads.
    pub reach: f32,
    /// How much of each line nearest a junction, in radii there, is cut off
    /// and rebuilt straight: thinning bends lines as they near a junction.
    pub junction: f32,

    // Shaping the strokes.
    /// How far the line is smoothed, in widths - enough to iron out pixel
    /// steps, not enough to round a corner.
    pub smoothing: f32,
    /// How far a curve may stray from the traced line, in widths.
    pub tolerance: f32,
    /// Straight stretches shorter than this many widths are left to curves.
    pub min_straight: f32,

    // Angles, in degrees.
    /// A turn at least this sharp, made at a point, is a corner.
    pub corner: f32,
    /// A stretch turning less than this over half a width is straight.
    pub straight: f32,
    /// Lines meeting at a junction within this of straight on are one stroke.
    pub straight_through: f32,
}

impl Default for Settings {
    fn default() -> Settings {
        Settings {
            text_threshold: 0.2,
            min_word_area: 100.0,
            speck_height: 0.5,
            margin: 1.0,
            ring: 0.4,
            min_ink: 0.003,
            min_coverage: 0.03,
            max_hole: 0.002,
            background_spread: 8,
            target_stroke: 14.0,
            spur: 1.5,
            fork: 0.0,
            merge: 0.75,
            reach: 1.5,
            junction: 1.5,
            smoothing: 0.1,
            tolerance: 0.04,
            min_straight: 0.8,
            corner: 35.0,
            straight: 8.0,
            straight_through: 40.0,
        }
    }
}

impl Settings {
    /// These settings with some changed, from text like `margin=0.5, spur=1.2`.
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
                "text_threshold" => &mut settings.text_threshold,
                "min_word_area" => &mut settings.min_word_area,
                "speck_height" => &mut settings.speck_height,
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
                "spur" => &mut settings.spur,
                "fork" => &mut settings.fork,
                "merge" => &mut settings.merge,
                "reach" => &mut settings.reach,
                "junction" => &mut settings.junction,
                "smoothing" => &mut settings.smoothing,
                "tolerance" => &mut settings.tolerance,
                "min_straight" => &mut settings.min_straight,
                "corner" => &mut settings.corner,
                "straight" => &mut settings.straight,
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
        let changed = Settings::default().with_overrides(" margin=0.5, spur = 1.2,background_spread=12 ").unwrap();
        assert_eq!(changed.margin, 0.5);
        assert_eq!(changed.spur, 1.2);
        assert_eq!(changed.background_spread, 12);
        assert_eq!(changed.fork, Settings::default().fork);
        assert_eq!(Settings::default().with_overrides("").unwrap(), Settings::default());
    }

    #[test]
    fn overrides_say_what_is_wrong_with_them() {
        assert!(Settings::default().with_overrides("margn=0.5").unwrap_err().contains("margn"));
        assert!(Settings::default().with_overrides("margin=wide").unwrap_err().contains("wide"));
        assert!(Settings::default().with_overrides("margin").is_err());
    }
}
