# Models

## text-detection.onnx

The text detection model from [ocrs](https://github.com/robertknight/ocrs) by
Robert Knight, used unchanged to find the words on a card for Card Art's text
tracing. It is built into the app (`include_bytes!` in
`src/card_text/detect.rs`), so it works offline.

- Downloaded from `https://ocrs-models.s3-accelerate.amazonaws.com/text-detection.onnx`,
  as the ocrs project's `download-models.sh` does. That script asks apps that
  ship ocrs to bundle their own copy rather than rely on the URL.
- Training code and details: https://github.com/robertknight/ocrs-models
- Licence: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), as
  given on the model card at https://huggingface.co/robertknight/ocrs. The
  models are trained on the HierText dataset (CC BY-SA 4.0) and synthetic data.
