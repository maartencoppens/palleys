// Instellingen van de AI-pipeline. Wijzigingen hier veranderen de kost per preview.

export const MAX_POSE_ATTEMPTS = 3;
// Poses die een admin zelf uploadt (gemaakt in een andere tool): kosten geen credits, dus los van MAX_POSE_ATTEMPTS.
// Wel een grens, want elke upload blijft in R2 staan tot de pose vastligt.
export const MAX_UPLOADED_POSES = 8;
// Meshy multi-image-to-3D: 2 tot 4 views van dezelfde pose (voorkant eerst) in één model. Meer dan 4 weigert Meshy.
export const MIN_MESHY_VIEWS = 2;
export const MAX_MESHY_VIEWS = 4;
// Views worden verkleind (en als WebP gestuurd) voor ze naar Meshy gaan: ze gaan als data-URI in één JSON-request.
export const MESHY_VIEW_MAX_PX = 2048;

// Nano Banana Pro (Gemini). Hogere imageSize = duurder per pose.
export const POSE_IMAGE_CONFIG = {
  aspectRatio: "1:1",
  imageSize: "1K",
} as const;

// Meshy image-to-3D. glb voor de viewer, obj (+ mtl) voor de printer.
export const MESHY_TASK_OPTIONS = {
  ai_model: "meshy-7.1",
  should_remesh: true,
  target_polycount: 150_000, // Meshy laat 100 tot 300.000 toe
  target_formats: ["glb", "obj"],
};

export const MAX_MODEL_BYTES = 100 * 1024 * 1024;

// Foto's worden verkleind voor ze naar Gemini gaan: de API heeft een limiet
// op de totale grootte van een request, en grotere foto's maken de pose niet beter.
export const GEMINI_INPUT_MAX_PX = 1536;
export const GEMINI_INPUT_JPEG_QUALITY = 90;
