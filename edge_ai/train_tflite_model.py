"""
Iteration 1 (Tasks 1.2 & 1.3): MobileNetV2 Transfer Learning & TFLite Quantization Script.
Trains a waste classification CNN from a folder dataset (`dataset/<class_name>/*.jpg`)
and exports a quantized `edge_ai/models/sortbot_mobilenetv2.tflite` ready for Raspberry Pi 4.
"""

from __future__ import annotations

import argparse
from pathlib import Path


def train_and_export(dataset_dir: Path, output_tflite: Path, epochs: int = 15) -> None:
    import tensorflow as tf  # type: ignore

    img_size = (224, 224)
    batch_size = 32

    train_ds = tf.keras.utils.image_dataset_from_directory(
        dataset_dir,
        validation_split=0.2,
        subset="training",
        seed=42,
        image_size=img_size,
        batch_size=batch_size,
    )
    val_ds = tf.keras.utils.image_dataset_from_directory(
        dataset_dir,
        validation_split=0.2,
        subset="validation",
        seed=42,
        image_size=img_size,
        batch_size=batch_size,
    )

    class_names = train_ds.class_names
    print(f"[Train] Detected {len(class_names)} classes: {class_names}")

    base_model = tf.keras.applications.MobileNetV2(
        input_shape=(224, 224, 3), include_top=False, weights="imagenet"
    )
    base_model.trainable = False

    inputs = tf.keras.Input(shape=(224, 224, 3))
    x = tf.keras.layers.Rescaling(1.0 / 255.0)(inputs)
    x = tf.keras.layers.RandomFlip("horizontal")(x)
    x = tf.keras.layers.RandomRotation(0.08)(x)
    x = base_model(x, training=False)
    x = tf.keras.layers.GlobalAveragePooling2D()(x)
    x = tf.keras.layers.Dropout(0.25)(x)
    outputs = tf.keras.layers.Dense(len(class_names), activation="softmax")(x)

    model = tf.keras.Model(inputs, outputs)
    model.compile(
        optimizer=tf.keras.optimizers.Adam(learning_rate=1e-3),
        loss="sparse_categorical_crossentropy",
        metrics=["accuracy"],
    )
    model.fit(train_ds, validation_data=val_ds, epochs=epochs)

    # Convert & quantize to lightweight TensorFlow Lite model for Raspberry Pi 4
    converter = tf.lite.TFLiteConverter.from_keras_model(model)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    tflite_bytes = converter.convert()

    output_tflite.parent.mkdir(parents=True, exist_ok=True)
    output_tflite.write_bytes(tflite_bytes)
    (output_tflite.parent / "labels.txt").write_text("\n".join(class_names), encoding="utf-8")
    print(f"[Export] Quantized TFLite model saved to {output_tflite} ({len(tflite_bytes) / 1024:.1f} KB)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Train & quantize SortBot MobileNetV2 TFLite model")
    parser.add_argument("--dataset", type=Path, required=True, help="Path to labeled image folders")
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).resolve().parent / "models" / "sortbot_mobilenetv2.tflite",
    )
    parser.add_argument("--epochs", type=int, default=15)
    args = parser.parse_args()
    train_and_export(args.dataset, args.output, args.epochs)
