# Models

## ppocrv5_mobile_det.onnx

PaddleOCR's PP-OCRv5 mobile text detection model, used unchanged to find the
text on a card for Card Art's text tracing. It is built into the app
(`include_bytes!` in `src/card_text/detect.rs`) and run by
[rten](https://github.com/robertknight/rten), so it works offline with no
native runtime.

- From PaddlePaddle's official ONNX export:
  https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx (`inference.onnx`).
- Project: https://github.com/PaddlePaddle/PaddleOCR
- Licence: Apache License 2.0, as given on the model card.
- Preprocessing and post-processing follow the export's `inference.yml`:
  BGR, ImageNet mean and deviation, sides a multiple of 32; DB
  post-processing with threshold 0.3, box score 0.6 and unclip ratio 1.5.
