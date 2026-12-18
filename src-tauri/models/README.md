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

## MobileSAM (downloaded, not in this folder)

Card Art's object select uses MobileSAM, a small Segment Anything model. At
about 45 MB it is not built into the app - that would triple the installer,
and every update downloads the whole installer. It is downloaded the first
time object select is used, into `models/mobilesam` under the app's local
data folder, and run by rten like the text model. See `src/segment/model.rs`.

- From Acly's ONNX export, pinned to revision
  `0d3b403339b4674a82493d5e97964dd78089ddc8`:
  https://huggingface.co/Acly/MobileSAM
  - `mobile_sam_image_encoder.onnx`, kept as `image_encoder.onnx`
    (SHA-256 `580f5fb648ea1062c0aabc26217aed56921985f03f0cbbd852bba81d760cc749`)
  - `sam_mask_decoder_multi.onnx`, kept as `mask_decoder.onnx`
    (SHA-256 `8976b90a87ba50a6a72217a5ff994f7d25ce16f2229fcc1ed259e1294c622ffe`)
- Project: https://github.com/ChaoningZhang/MobileSAM, built on Segment
  Anything (https://github.com/facebookresearch/segment-anything).
- Licence: Apache License 2.0 (MobileSAM and Segment Anything); the export's
  repository is MIT.
- The encoder export normalises and pads the image itself: it takes raw RGB
  pixels, height x width x 3, longer side 1024. The decoder is Segment
  Anything's own ONNX export: points in the encoder's frame, labelled 1 on,
  0 off, 2 and 3 for a box's corners, -1 for padding; four masks back at the
  size asked for, the first for prompts that pin the object down and the
  other three a small, middle and large reading of a single click.
