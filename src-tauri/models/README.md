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

## SAM 2.1 Large (downloaded, not in this folder)

Object select's detailed model, SAM 2.1 Large, follows fine detail far more
closely than MobileSAM. At about 910 MB it is downloaded the first time it is
chosen, into `models/sam2.1-hiera-large` under the app's local data folder.
It is run by ONNX Runtime (the `ort` crate) with DirectML, on any DirectX 12
graphics card, and on the processor where DirectML cannot be used. See
`src/segment/sam2.rs`.

- From Hugging Face's ONNX export for Transformers.js, pinned to revision
  `f77aa0cb60f91ab60413af243026a393424ab069`:
  https://huggingface.co/onnx-community/sam2.1-hiera-large-ONNX
  - `onnx/vision_encoder.onnx`
    (SHA-256 `ad3a8161c6bd6d8beea811300c60e20d626035feaa3c19622ace27b22e25bec8`)
  - `onnx/vision_encoder.onnx_data`
    (SHA-256 `88c501a65b6aaeac99b65a275f3f559727404283930d107d499fda8714ba7e5a`)
  - `onnx/prompt_encoder_mask_decoder.onnx`
    (SHA-256 `a21b3b09f6e5f5838d630d92a150914ca58f8f58b603b8f53fc32b03da982203`)
  - `onnx/prompt_encoder_mask_decoder.onnx_data`
    (SHA-256 `bfdcd4f7ee04298a82fe1aaf1bd7b8edf544d36901e1a886f01892fb915bd63c`)
  - Each `.onnx` finds its weights in the `.onnx_data` beside it by name, so
    the files keep the export's names.
- Project: https://github.com/facebookresearch/sam2 (Meta).
- Licence: Apache License 2.0.
- The encoder takes the image squeezed to 1024 x 1024, as 0 to 1 normalised
  by ImageNet's mean and spread, channels first - SAM 2's own transforms,
  which the app matches to a few millionths. The decoder takes points in that
  square, labelled 1 on and 0 off, and gives three masks at 256 x 256 over the
  whole image - a small, middle and large reading - with their scores.
- Checked against Meta's PyTorch code on a card: the same scores, and masks
  overlapping 99-100% (the rest is JPEG decoders differing by a level).
