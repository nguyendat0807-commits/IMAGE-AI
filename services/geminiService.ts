import { GoogleGenAI, Modality, Type } from "@google/genai";
import type { GenerateContentResponse } from "@google/genai";
import type { SourceImage, GeneratedPerspectivePrompts, ModelConfig } from '../types';
import { getActiveKey, rotateToNextKey, hasApiKeys } from './keyManager';

// Deprecated: For backward compatibility only
const API_KEY = process.env.API_KEY;

/**
 * Check if an API key has a valid format (Gemini API keys start with "AIza")
 */
const isValidApiKey = (key: string | undefined | null): key is string => {
  return typeof key === 'string' && key.length > 10 && key.startsWith('AIza');
};

// Helper to get current API client with active key
const getAIClientWithKey = (): GoogleGenAI => {
  const userKey = getActiveKey();
  const envKey = API_KEY;

  // Prioritize user's key from Key Manager, then fallback to env key
  const validUserKey = isValidApiKey(userKey) ? userKey : null;
  const validEnvKey = isValidApiKey(envKey) ? envKey : null;

  const keyToUse = validUserKey || validEnvKey;

  if (!keyToUse) {
    throw new Error("No valid API key configured. Please add an API key in the Key Manager (click 'API Keys' button in the header).");
  }
  return new GoogleGenAI({ apiKey: keyToUse });
};

// Helper to handle Pro Model initialization
const getAIClient = async (usePro: boolean): Promise<{ client: GoogleGenAI, model: string }> => {
  if (usePro) {
    // Accessing aistudio via any cast to avoid type conflicts with global definitions
    // and to handle the void return type of openSelectKey correctly.
    const win = window as any;
    if (win.aistudio) {
      const hasKey = await win.aistudio.hasSelectedApiKey();
      if (!hasKey) {
        await win.aistudio.openSelectKey();
      }
    }
    // When using Pro, use the active key from keyManager or fallback to env key (only if valid)
    const userKey = getActiveKey();
    const envKey = process.env.API_KEY;
    const validUserKey = isValidApiKey(userKey) ? userKey : null;
    const validEnvKey = isValidApiKey(envKey) ? envKey : null;
    const keyToUse = validUserKey || validEnvKey;

    if (!keyToUse) {
      throw new Error("No valid API key configured. Please add an API key in the Key Manager (click 'API Keys' button in the header).");
    }

    return {
      client: new GoogleGenAI({ apiKey: keyToUse }),
      model: 'gemini-2.5-flash-image'
    };
  }
  // For non-Pro, use keyManager or fallback
  return { client: getAIClientWithKey(), model: 'gemini-2.5-flash-image' };
};

/**
 * Extracts the base64 image data from a Gemini API response.
 * @param response - The response object from the API.
 * @returns The base64 encoded image string, or null if not found.
 */
const extractBase64Image = (response: GenerateContentResponse): string | null => {
  if (response.candidates && response.candidates.length > 0 && response.candidates[0].content && response.candidates[0].content.parts) {
    for (const part of response.candidates[0].content.parts) {
      if (part.inlineData) {
        return `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
      }
    }
  }
  return null;
};

// Helper to determine image dimensions
const getImageDimensions = (sourceImage: SourceImage): Promise<{ width: number, height: number }> => {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined') {
      resolve({ width: 1024, height: 1024 }); // Fallback
      return;
    }
    const img = new Image();
    img.onload = () => resolve({ width: img.width, height: img.height });
    img.onerror = reject;
    img.src = `data:${sourceImage.mimeType};base64,${sourceImage.base64}`;
  });
};

// Helper to find closest supported aspect ratio
const getClosestAspectRatio = (width: number, height: number): string => {
  const ratio = width / height;
  const supported = [
    { id: '1:1', val: 1 },
    { id: '16:9', val: 16 / 9 },
    { id: '9:16', val: 9 / 16 },
    { id: '4:3', val: 4 / 3 },
    { id: '3:4', val: 3 / 4 },
  ];
  // Find closest
  const closest = supported.reduce((prev, curr) => {
    return Math.abs(curr.val - ratio) < Math.abs(prev.val - ratio) ? curr : prev;
  });
  return closest.id;
};

/**
 * Generates multiple images based on a source image and a text prompt.
 */
export const generateImages = async (
  sourceImage: SourceImage,
  prompt: string,
  renderType: 'exterior' | 'interior' | 'floorplan' | 'masterplan' | '3d_floorplan',
  count: number,
  aspectRatio: string,
  referenceImage: SourceImage | null = null,
  isAnglePrompt: boolean = false,
  useRawPrompt: boolean = false,
  isCompletionTask: boolean = false,
  modelConfig: ModelConfig = { usePro: false, resolution: '2K' },
  referenceImages: (SourceImage | null)[] = [] // NEW: Support multiple reference images
): Promise<string[]> => {
  // Check if we have any API keys configured
  if (!hasApiKeys() && !API_KEY) {
    throw new Error("No API key configured. Please add an API key in the Key Manager.");
  }

  const { client, model } = await getAIClient(modelConfig.usePro);

  // Detect and resolve aspect ratio if Auto
  let targetAspectRatio = aspectRatio;
  if (targetAspectRatio === 'Auto') {
    try {
      const { width, height } = await getImageDimensions(sourceImage);
      targetAspectRatio = getClosestAspectRatio(width, height);
    } catch (e) {
      targetAspectRatio = '16:9'; // Default fallback
    }
  }

  // Collect all valid reference images (from both single referenceImage and referenceImages array)
  const allReferenceImages: SourceImage[] = [];

  // Add single referenceImage if provided (backward compatibility)
  if (referenceImage) {
    allReferenceImages.push(referenceImage);
  }

  // Add all non-null images from referenceImages array
  if (referenceImages && referenceImages.length > 0) {
    referenceImages.forEach(img => {
      if (img && !allReferenceImages.some(existing => existing.base64 === img.base64)) {
        allReferenceImages.push(img);
      }
    });
  }

  const hasReferenceImages = allReferenceImages.length > 0;
  const referenceCount = allReferenceImages.length;

  const generationPromises = Array(count).fill(0).map(async () => {
    let textPart = { text: prompt };
    const parts: any[] = [
      {
        inlineData: {
          data: sourceImage.base64,
          mimeType: sourceImage.mimeType,
        },
      },
    ];

    // Add all reference images to parts
    allReferenceImages.forEach((refImg, index) => {
      parts.push({
        inlineData: {
          data: refImg.base64,
          mimeType: refImg.mimeType,
        },
      });
    });

    if (useRawPrompt) {
      // Use the prompt as-is from the caller.
    } else if (isCompletionTask) {
      if (renderType === 'exterior') {
        textPart.text = `You are an expert architectural visualizer. The provided image shows an unfinished building. Your task is to complete the building photorealistically based on the following user instruction: "${prompt}". You must retain the existing structure from the image and build upon it to create a finished house. The result should be a beautiful, complete, and realistic architectural render.`;
      } else { // for interior
        textPart.text = `You are an expert interior designer. The provided image shows an unfinished, empty room. Your task is to furnish and complete the room photorealistically based on the following user instruction: "${prompt}". You must retain the existing structural elements like walls, windows, and doors from the image, and build upon it to create a finished interior scene. The final output must be a beautiful, complete, and realistic architectural render.`;
      }
    } else if (isAnglePrompt) {
      let subject: string;
      let sketchType: string;
      switch (renderType) {
        case 'exterior':
          subject = 'building';
          sketchType = 'architectural sketch';
          break;
        case 'interior':
          subject = 'room';
          sketchType = 'interior sketch';
          break;
        case 'floorplan':
          subject = 'room';
          sketchType = '3D interior render';
          break;
        case 'masterplan':
          subject = 'site plan';
          sketchType = '3D aerial render';
          break;
        case '3d_floorplan':
          subject = 'floorplan';
          sketchType = '3D floorplan';
          break;
        default:
          subject = 'room';
          sketchType = 'interior sketch';
          break;
      }
      textPart.text = `The user wants to change the camera angle of the provided ${sketchType}. Render the exact same ${subject} from the image, but from this new perspective: "${prompt}". The prompt's main goal is to define the camera shot, not to add new content to the scene.`;
    } else if (renderType === 'floorplan') {
      if (hasReferenceImages) {
        const refDescription = referenceCount === 1
          ? 'The second image is a reference for style ONLY.'
          : `Images 2 through ${referenceCount + 1} are reference images for style ONLY. Combine the best elements from all reference images: colors, materials, lighting mood, and textures.`;
        textPart.text = `The user's prompt is: "${prompt}". You are an expert 3D architectural visualizer. Your task is to convert the provided 2D floorplan (FIRST image) into a photorealistic 3D interior render. You MUST adhere strictly to the layout from the floorplan. ${refDescription} Apply the mood, lighting, materials, and color palette from the reference image(s) to the room generated from the floorplan. It is ABSOLUTELY FORBIDDEN to copy any structural elements, furniture layout, OR ASPECT RATIO/FRAMING from the style reference image(s). The output image MUST preserve the aspect ratio of the FIRST INPUT IMAGE (floorplan), NOT the reference images. The final render should be from a human-eye level perspective inside the room.`;
      } else {
        textPart.text = `You are an expert 3D architectural visualizer. Your task is to convert the provided 2D floorplan image into a photorealistic 3D interior render, viewed from a human-eye level perspective inside the room. Adhere strictly to the layout, dimensions, and placement of walls, doors, and windows as shown in the floorplan. The user's request is: "${prompt}". Create a beautiful and realistic image based on these instructions.`;
      }
    } else if (renderType === '3d_floorplan') {
      textPart.text = `${prompt}
        CRITICAL INSTRUCTIONS:
        - Input is a 2D technical floorplan. Output must be a high-quality 3D render (isometric or top-down based on the prompt).
        - Strictly maintain the wall layout, door placement, and room proportions of the source image.
        - Extrude walls to 3D.
        - Furnish the rooms according to the prompt and the function implied by the 2D plan.
        - Ensure lighting matches the requested mood.`;
    } else if (renderType === 'masterplan') {
      textPart.text = `You are an expert 3D architectural visualizer. Your task is to convert the provided 2D masterplan/site plan into a photorealistic 3D aerial render (bird's eye view).
        CRITICAL INSTRUCTIONS:
        - Strictly adhere to the zoning, road layout, and building placement shown in the masterplan.
        - Interpret the colored zones and lines as roads, green spaces, water bodies, and building footprints accurately.
        - Extrude the buildings to 3D based on their footprints.
        - User's specific instruction: "${prompt}".
        - The result must be a high-quality, realistic aerial visualization of the area.`;
    } else if (hasReferenceImages) {
      const subjectType = renderType === 'exterior' ? 'building' : 'room';
      const shotType = renderType === 'exterior' ? 'exterior shot' : 'interior shot';
      const refDescription = referenceCount === 1
        ? 'The second image is a reference for style ONLY. Apply the mood, lighting, and color palette from this second image.'
        : `Images 2 through ${referenceCount + 1} are reference images for style ONLY. COMBINE the best elements from ALL reference images: take inspiration from their colors, materials, lighting mood, textures, and atmosphere. Create a harmonious blend of styles from all references.`;
      textPart.text = `The user's prompt is: "${prompt}". You are creating a realistic architectural render. The FIRST image is the architectural sketch. CRITICAL: You MUST use the exact structure, perspective, camera angle, and ASPECT RATIO from this first sketch. Do not change the view or crop the image. ${refDescription} Apply these styles to the ${subjectType} from the first sketch. It is ABSOLUTELY FORBIDDEN to copy any shapes, objects, architectural elements, scene composition (like window frames or foreground elements), OR ASPECT RATIO/FRAMING from the reference image(s). The output image MUST have the EXACT SAME aspect ratio as the FIRST INPUT IMAGE (source image), NOT any reference image. The final render must be an ${shotType} based on the user's prompt.`;
    } else if (renderType === 'interior') {
      textPart.text = `You are an expert 3D architectural visualizer specializing in photorealistic interior renders. Your task is to convert the provided interior design sketch or image into a high-quality, realistic photograph based on this request: "${prompt}".
        
        CRITICAL REQUIREMENT:
        - Strictly preserve the EXACT camera angle, perspective, and field of view of the source image.
        - Do NOT rotate, zoom, crop, or shift the composition.
        - The structural geometry (walls, windows, furniture placement) must match the input 100%.
        - Focus solely on applying photorealistic materials, textures, and lighting to the existing scene.`;
    } else {
      textPart.text = `You are an expert architectural visualizer. Your task is to convert the provided architectural sketch or image into a high-quality, photorealistic exterior render based on this request: "${prompt}".
        
        CRITICAL REQUIREMENT:
        - Strictly preserve the EXACT camera angle, perspective, and field of view of the source image.
        - Do NOT rotate, zoom, crop, or shift the composition.
        - The structural geometry must match the input 100%.
        - Focus solely on applying photorealistic materials, textures, and lighting to the existing structure.`;
    }

    // Append instructions to keep ratio if using free model or if extra reinforcement needed
    if (targetAspectRatio) {
      textPart.text += `. The final image must have a ${targetAspectRatio} aspect ratio.`;
    }

    parts.push(textPart);

    const config: any = {
      responseModalities: [Modality.IMAGE],
    };

    if (modelConfig.usePro) {
      config.imageConfig = {
        imageSize: modelConfig.resolution, // "2K" or "4K"
        aspectRatio: targetAspectRatio
      };
    }

    try {
      const response = await client.models.generateContent({
        model: model,
        contents: { parts },
        config: config,
      });
      return extractBase64Image(response);
    } catch (err: any) {
      const msg = String(err?.message || err);

      // If we get 403/PERMISSION_DENIED, try rotating to next key
      if (msg.includes("PERMISSION_DENIED") || msg.includes("403") || msg.includes("API_KEY_INVALID")) {
        console.warn("API key error detected, attempting to rotate to next key...");

        const rotated = rotateToNextKey();
        if (rotated) {
          console.log("Rotated to next API key, retrying...");
          // Retry with new key
          const { client: newClient, model: newModel } = await getAIClient(modelConfig.usePro);
          const retryResponse = await newClient.models.generateContent({
            model: newModel,
            contents: { parts },
            config: config,
          });
          return extractBase64Image(retryResponse);
        } else {
          console.error("No alternative API keys available for rotation.");
        }

        // If still Pro and rotation failed, fallback to free model
        if (modelConfig.usePro) {
          console.warn("All keys failed, attempting fallback to free model.");
          const { client: freeClient, model: freeModel } = await getAIClient(false);
          const freeConfig: any = { responseModalities: [Modality.IMAGE] };
          const freeResp = await freeClient.models.generateContent({
            model: freeModel,
            contents: { parts },
            config: freeConfig,
          });
          return extractBase64Image(freeResp);
        }
      }

      throw err;
    }

  });

  const results = await Promise.all(generationPromises);

  return results.filter((result): result is string => result !== null);
};

export const generateVR360 = async (source: SourceImage | null, prompt: string, mode: 'create' | 'improve', modelConfig: ModelConfig): Promise<string | null> => {
  const { client, model } = await getAIClient(modelConfig.usePro);
  const parts: any[] = [];
  if (source && mode === 'improve') {
    parts.push({ inlineData: { data: source.base64, mimeType: source.mimeType } });
  }
  const systemInstruction = mode === 'improve'
    ? `Expert 360 Panorama Artist. Transform the provided equirectangular 360 panorama into a photorealistic architectural render. CRITICAL: Output MUST be SEAMLESS. Ensure the projection is Equirectangular (2:1 ratio). Request: ${prompt}`
    : `Expert 360 Panorama Architect. Generate a high-quality 360-degree equirectangular panorama image. CRITICAL: SEAMLESS output. Request: ${prompt}`;
  parts.push({ text: systemInstruction });

  const response = await client.models.generateContent({
    model,
    contents: { parts },
    config: {
      responseModalities: [Modality.IMAGE],
      imageConfig: { aspectRatio: '16:9' as any }
    }
  });
  return extractBase64Image(response);
};

export const upscaleImage = async (
  sourceImage: SourceImage,
  target: '2k' | '4k',
  modelConfig: ModelConfig = { usePro: true, resolution: '4K' } // Default to Pro for Upscale
): Promise<string | null> => {
  if (!hasApiKeys() && !API_KEY) {
    throw new Error("No API key configured. Please add an API key in the Key Manager.");
  }

  // Force Pro model for upscaling
  const { client, model } = await getAIClient(true);

  // Automatically detect and enforce the closest supported aspect ratio to prevent cropping
  let aspectRatioConfig = '1:1';
  let dimensionInfo = '';

  try {
    const { width, height } = await getImageDimensions(sourceImage);
    aspectRatioConfig = getClosestAspectRatio(width, height);
    dimensionInfo = `The original image dimensions are ${width}x${height} (Ratio approx ${(width / height).toFixed(2)}).`;
  } catch (e) {
    console.warn("Could not determine image dimensions for aspect ratio, defaulting to 1:1");
  }

  const prompt = `High-fidelity architectural image enhancement. Keep the original composition, materials, lighting, color palette, and design exactly the same. Only improve clarity, texture detail, and realism. Sharpen edges, refine fine details, correct noise and blur, restore damaged areas, and produce a crisp, high-resolution image. Do not alter objects, shapes, furniture layout, façade design, or environment. Preserve true material qualities (wood grain, stone texture, metal reflections, glass transparency). Enhance dynamic range and color balance naturally without stylistic changes.
  
  Upscale target: ${target.toUpperCase()} resolution.
  ${dimensionInfo}
  The output image MUST have the same aspect ratio as the input image. Do not crop, squeeze, or distort the subjects.`;

  const config: any = {
    responseModalities: [Modality.IMAGE],
    imageConfig: {
      imageSize: target.toUpperCase(),
      aspectRatio: aspectRatioConfig // Enforce the detected aspect ratio
    }
  };

  const response = await client.models.generateContent({
    model: model,
    contents: {
      parts: [
        {
          inlineData: {
            data: sourceImage.base64,
            mimeType: sourceImage.mimeType,
          },
        },
        {
          text: prompt,
        },
      ],
    },
    config: config,
  }
  );

  return extractBase64Image(response);
};

export const editImage = async (
  sourceImage: SourceImage,
  maskImage: SourceImage,
  prompt: string,
  modelConfig: ModelConfig = { usePro: false, resolution: '2K' }
): Promise<string | null> => {
  if (!hasApiKeys() && !API_KEY) {
    throw new Error("No API key configured. Please add an API key in the Key Manager.");
  }

  const { client, model } = await getAIClient(modelConfig.usePro);

  // Detect aspect ratio to preserve quality
  let aspectRatioConfig = '1:1';
  try {
    const { width, height } = await getImageDimensions(sourceImage);
    aspectRatioConfig = getClosestAspectRatio(width, height);
  } catch (e) { }

  const engineeredPrompt = `You are an expert photo editor. You will receive an original image, a mask image, and a text prompt. Your task is to edit the original image *exclusively* within the white area defined by the mask. The black area of the mask represents the parts of the image that MUST remain completely untouched. The user's instruction for the edit is: "${prompt}". Whether this involves adding a new object, removing an existing one, or altering features, confine all changes strictly to the masked region. The final output should be a photorealistic image where the edits are seamlessly blended with the surrounding, unchanged areas. CRITICAL: Preserve the original image aspect ratio and dimensions. Do not crop.`;

  const config: any = {
    responseModalities: [Modality.IMAGE],
  };
  if (modelConfig.usePro) {
    config.imageConfig = {
      imageSize: modelConfig.resolution,
      aspectRatio: aspectRatioConfig
    };
  }

  const response = await client.models.generateContent({
    model: model,
    contents: {
      parts: [
        { inlineData: { data: sourceImage.base64, mimeType: sourceImage.mimeType } },
        { inlineData: { data: maskImage.base64, mimeType: maskImage.mimeType } },
        { text: engineeredPrompt },
      ],
    },
    config: config,
  });

  return extractBase64Image(response);
};

export const generateImageFromText = async (prompt: string, aspectRatio: string = '1:1', modelConfig: ModelConfig = { usePro: false, resolution: '2K' }): Promise<string | null> => {
  if (!hasApiKeys() && !API_KEY) {
    throw new Error("No API key configured. Please add an API key in the Key Manager.");
  }

  const { client, model } = await getAIClient(modelConfig.usePro);

  const config: any = {
    responseModalities: [Modality.IMAGE],
  };

  if (modelConfig.usePro) {
    config.imageConfig = {
      aspectRatio: aspectRatio,
      imageSize: modelConfig.resolution
    };
  }

  const response = await client.models.generateContent({
    model: model,
    contents: { parts: [{ text: prompt }] },
    config: config
  });

  return extractBase64Image(response);
};

export const generateVideo = async (
  prompt: string,
  sourceImage: SourceImage | null,
  onStatusUpdate: (status: string) => void
): Promise<string | null> => {
  // Get valid API key
  const userKey = getActiveKey();
  const envKey = API_KEY;
  const validUserKey = isValidApiKey(userKey) ? userKey : null;
  const validEnvKey = isValidApiKey(envKey) ? envKey : null;
  const keyToUse = validUserKey || validEnvKey;

  if (!keyToUse) {
    throw new Error("No valid API key configured. Please add an API key in the Key Manager (click 'API Keys' button in the header).");
  }

  const win = window as any;
  if (win.aistudio) {
    const hasKey = await win.aistudio.hasSelectedApiKey();
    if (!hasKey) {
      await win.aistudio.openSelectKey();
    }
  }
  const client = new GoogleGenAI({ apiKey: keyToUse });

  onStatusUpdate("Bắt đầu yêu cầu tạo video...");

  let operation;
  const videoParams: any = {
    model: 'veo-3.1-fast-generate-preview',
    prompt: prompt,
    config: {
      numberOfVideos: 1,
    },
  };

  if (sourceImage) {
    videoParams.image = {
      imageBytes: sourceImage.base64,
      mimeType: sourceImage.mimeType,
    };
  }

  operation = await client.models.generateVideos(videoParams);

  onStatusUpdate("Yêu cầu đã được gửi. Đang chờ AI xử lý. Quá trình này có thể mất vài phút.");

  let pollCount = 0;
  while (!operation.done) {
    await new Promise(resolve => setTimeout(resolve, 10000));
    pollCount++;
    onStatusUpdate(`Đang kiểm tra tiến độ lần thứ ${pollCount}... Vui lòng kiên nhẫn.`);
    operation = await client.operations.getVideosOperation({ operation: operation });
  }

  onStatusUpdate("Xử lý hoàn tất! Đang tải video...");

  const downloadLink = operation.response?.generatedVideos?.[0]?.video?.uri;
  if (downloadLink) {
    const response = await fetch(`${downloadLink}&key=${keyToUse}`);
    if (!response.ok) {
      onStatusUpdate("Tải video thất bại.");
      throw new Error("Failed to download video file.");
    }
    const videoBlob = await response.blob();
    const videoUrl = URL.createObjectURL(videoBlob);
    onStatusUpdate("Sẵn sàng để xem!");
    return videoUrl;
  }

  return null;
};

export type TourMoveType =
  | 'pan-left' | 'pan-right' | 'pan-up' | 'pan-down'
  | 'orbit-left' | 'orbit-right'
  | 'zoom-in' | 'zoom-out';

export const generateVirtualTourImage = async (
  sourceImage: SourceImage,
  moveType: TourMoveType,
  magnitude: number,
  modelConfig: ModelConfig = { usePro: false, resolution: '2K' }
): Promise<string | null> => {
  let prompt = '';
  const magnitudeText = {
    15: 'a small amount',
    30: 'a moderate amount',
    45: 'a large amount',
  }[magnitude as 15 | 30 | 45] || `${magnitude} degrees`;

  const baseInstruction = "You are a virtual camera operator. Re-render the provided scene from a new perspective based on the following precise instruction. You must maintain the exact same photorealistic style, architectural details, materials, lighting, and atmosphere as the original image.";

  switch (moveType) {
    case 'pan-left':
      prompt = `${baseInstruction} INSTRUCTION: PAN LEFT ${magnitude} DEGREES. This is a pure yaw rotation from a fixed camera position, as if on a tripod. Do not move the camera's location.`;
      break;
    case 'pan-right':
      prompt = `${baseInstruction} INSTRUCTION: PAN RIGHT ${magnitude} DEGREES. This is a pure yaw rotation from a fixed camera position, as if on a tripod. Do not move the camera's location.`;
      break;
    case 'pan-up':
      prompt = `${baseInstruction} INSTRUCTION: TILT UP ${magnitude} DEGREES. This is a pure pitch rotation from a fixed camera position, as if on a tripod. Do not move the camera's location.`;
      break;
    case 'pan-down':
      prompt = `${baseInstruction} INSTRUCTION: TILT DOWN ${magnitude} DEGREES. This is a pure pitch rotation from a fixed camera position, as if on a tripod. Do not move the camera's location.`;
      break;
    case 'orbit-left':
      prompt = `${baseInstruction} INSTRUCTION: ORBIT LEFT ${magnitude} DEGREES. The camera's physical position must move. Circle the camera to the left around the scene's central subject, keeping it in frame. Do not change camera height or lens properties.`;
      break;
    case 'orbit-right':
      prompt = `${baseInstruction} INSTRUCTION: ORBIT RIGHT ${magnitude} DEGREES. The camera's physical position must move. Circle the camera to the right around the scene's central subject, keeping it in frame. Do not change camera height or lens properties.`;
      break;
    case 'zoom-in':
      prompt = `${baseInstruction} INSTRUCTION: OPTICAL ZOOM IN (${magnitudeText}). The camera's physical position MUST NOT change. Decrease the lens's field of view to magnify the center of the image.`;
      break;
    case 'zoom-out':
      prompt = `${baseInstruction} INSTRUCTION: OPTICAL ZOOM OUT (${magnitudeText}). The camera's physical position MUST NOT change. Increase the lens's field of view to make the scene appear farther away.`;
      break;
  }

  const images = await generateImages(sourceImage, prompt, 'exterior', 1, 'Auto', null, false, true, false, modelConfig);
  return images.length > 0 ? images[0] : null;
};

export const generateMoodImages = async (
  sourceImage: SourceImage,
  modelConfig: ModelConfig = { usePro: false, resolution: '2K' }
): Promise<string[]> => {
  if (!hasApiKeys() && !API_KEY) {
    throw new Error("No API key configured. Please add an API key in the Key Manager.");
  }

  const prompts = [
    "Ảnh chụp thực tế của công trình từ bản sketch, bối cảnh ban ngày lúc 10 giờ sáng với nắng gắt và bóng đổ sắc nét.",
    "Ảnh chụp thực tế của công trình từ bản sketch, bối cảnh giữa trưa lúc 11 giờ, trời nhiều mây (overcast) với ánh sáng mềm, khuếch tán và không có nắng trực tiếp.",
    "Ảnh chụp thực tế của công trình từ bản sketch, trong buổi hoàng hôn lúc 4 giờ chiều với ánh sáng vàng ấm và bóng đổ dài.",
    "Ảnh chụp thực tế của công trình từ bản sketch, trong giờ xanh (blue hour) khoảng 6 giờ tối, với ánh sáng xanh đậm và đèn nội thất được bật sáng.",
  ];

  const generationPromises = prompts.map(prompt =>
    generateImages(sourceImage, prompt, 'exterior', 1, 'Auto', null, false, true, false, modelConfig)
  );

  const results = await Promise.all(generationPromises);
  const flattenedResults = results.flat();

  if (flattenedResults.length < 4) {
    console.warn("Expected 4 images, but received " + flattenedResults.length);
  }

  return flattenedResults.filter((result): result is string => result !== null);
};

export const mergeFurniture = async (roomImage: SourceImage, furnitureImage: SourceImage, prompt: string, modelConfig: ModelConfig = { usePro: false, resolution: '2K' }): Promise<string | null> => {
  const engineeredPrompt = `You are an expert interior designer. I have two images: 1) An empty room, and 2) A piece of furniture or a set of furniture. Your task is to realistically place the furniture from the second image into the empty room in the first image. 
    User instruction: "${prompt}".
    Ensure the perspective, lighting, shadows, and scale are perfectly matched to the room. The result must be a photorealistic interior photograph.`;

  const results = await generateImages(
    roomImage,
    engineeredPrompt,
    'interior',
    1,
    'Auto',
    furnitureImage,
    false,
    true,
    false,
    modelConfig
  );
  return results.length > 0 ? results[0] : null;
};

export const changeMaterial = async (sourceImage: SourceImage, referenceImage: SourceImage | null, prompt: string, modelConfig: ModelConfig = { usePro: false, resolution: '2K' }): Promise<string | null> => {
  const engineeredPrompt = `You are an expert architectural visualizer. Your task is to modify the materials or colors in the provided image based on the user's request.
     User instruction: "${prompt}".
     Keep the geometry, lighting, and composition exactly the same. Only change the surface materials/colors as requested. The result must be photorealistic.`;

  const results = await generateImages(
    sourceImage,
    engineeredPrompt,
    'exterior',
    1,
    'Auto',
    referenceImage,
    false,
    true,
    false,
    modelConfig
  );
  return results.length > 0 ? results[0] : null;
};

export const replaceModelInImage = async (sourceImage: SourceImage, referenceImage: SourceImage, prompt: string, modelConfig: ModelConfig = { usePro: false, resolution: '2K' }): Promise<string | null> => {
  const engineeredPrompt = `You are an expert image editor. I have two images: 
    1) A source image containing a scene.
    2) A reference image containing a specific object/model.
    
    Your task is to REPLACE an object in the source image with the object provided in the reference image.
    User instruction on what to replace: "${prompt}".
    
    Crucial Instructions:
    - Identify the object in the source image that matches the user's description.
    - Remove it and realisticially place the object from the reference image in its exact position.
    - Match the perspective, scale, lighting, and shadows of the original scene perfectly.
    - The new object must look like it belongs in the photo naturally.
    `;

  const results = await generateImages(
    sourceImage,
    engineeredPrompt,
    'exterior',
    1,
    'Auto',
    referenceImage,
    false,
    true,
    false,
    modelConfig
  );
  return results.length > 0 ? results[0] : null;
};

export const addObjectToImage = async (sourceImage: SourceImage, referenceImage: SourceImage, prompt: string, modelConfig: ModelConfig = { usePro: false, resolution: '2K' }): Promise<string | null> => {
  const engineeredPrompt = `You are an expert image editor. I have two images: 
    1) A source background image.
    2) A reference image containing an object (character, animal, or item).
    
    Your task is to ADD the object from the 2nd image into the 1st background image.
    User instruction on placement and context: "${prompt}".
    
    Crucial Instructions:
    - Insert the object naturally into the scene.
    - Match the perspective, scale, lighting, and shadows of the background perfectly.
    - If the user asks for a specific location, place it there.
    - The final result must be a photorealistic composite image.
    `;

  const results = await generateImages(
    sourceImage,
    engineeredPrompt,
    'exterior',
    1,
    'Auto',
    referenceImage,
    false,
    true,
    false,
    modelConfig
  );
  return results.length > 0 ? results[0] : null;
};

export const insertBuildingIntoSite = async (siteImage: SourceImage, buildingImage: SourceImage, prompt: string, modelConfig: ModelConfig = { usePro: false, resolution: '2K' }): Promise<string | null> => {
  const engineeredPrompt = `You are an expert architectural visualizer. I have two images: 1) A site photo (current state), and 2) A photo or render of a building/house.
    Your task is to realistically insert the building from the second image into the site shown in the first image.
    User instruction: "${prompt}".
    Ensure the perspective, scale, lighting, and shadows match the site environment perfectly. The result must look like a real photo taken at the site.`;

  const results = await generateImages(
    siteImage,
    engineeredPrompt,
    'exterior',
    1,
    'Auto',
    buildingImage,
    false,
    true,
    false,
    modelConfig
  );
  return results.length > 0 ? results[0] : null;
};

export const generatePerspectivePrompts = async (sourceImage: SourceImage): Promise<GeneratedPerspectivePrompts> => {
  const engineeredPrompt = `Analyze the provided architectural image. I want to generate more views of this project to create a complete set of visualizations. Suggest 3 sets of prompts for:
    1. "trungCanh": 5 Medium shots (e.g., viewing from the gate, from the garden, 3/4 view).
    2. "canCanh": 15 Artistic/Close-up shots (e.g., details of materials, balcony, window, architectural features, lighting effects).
    3. "noiThat": 10 Interior shots that would match this building's style (e.g., view from living room looking out, bedroom, kitchen).
    
    Return a VALID JSON object with keys "trungCanh", "canCanh", "noiThat". Each key must have an array of descriptive prompts in Vietnamese matching the requested counts.`;

  const response = await getAIClientWithKey().models.generateContent({
    model: 'gemini-2.5-flash',
    contents: {
      parts: [
        { inlineData: { data: sourceImage.base64, mimeType: sourceImage.mimeType } },
        { text: engineeredPrompt },
      ],
    },
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          trungCanh: { type: Type.ARRAY, items: { type: Type.STRING } },
          canCanh: { type: Type.ARRAY, items: { type: Type.STRING } },
          noiThat: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ["trungCanh", "canCanh", "noiThat"],
      },
    }
  });

  try {
    const jsonText = response.text || "{}";
    const cleanJson = jsonText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    return JSON.parse(cleanJson) as GeneratedPerspectivePrompts;
  } catch (e) {
    console.error("Failed to parse prompts JSON", e);
    return { trungCanh: [], canCanh: [], noiThat: [] };
  }
};

export const addCharacterToScene = async (sceneImage: SourceImage, characterImage: SourceImage, prompt: string, modelConfig: ModelConfig = { usePro: false, resolution: '2K' }): Promise<string | null> => {
  const engineeredPrompt = `You are an expert image editor. I have a scene image (1st image) and a character image (2nd image).
     Your task is to realisticially place the character from the 2nd image into the scene of the 1st image.
     Context/Action: "${prompt}".
     Adjust the character's lighting, shadow, and perspective to match the scene perfectly. The output must be photorealistic.`;

  const results = await generateImages(
    sceneImage,
    engineeredPrompt,
    'exterior',
    1,
    'Auto',
    characterImage,
    false,
    true,
    false,
    modelConfig
  );
  return results.length > 0 ? results[0] : null;
};

export const analyzeFloorplan = async (
  sourceImage: SourceImage,
  roomType: string,
  roomStyle: string
): Promise<string> => {
  // Helper to crop top 50% of image
  const cropImage = async (base64: string, mimeType: string): Promise<SourceImage> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const width = img.width;
        const height = img.height / 2; // Top half
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error("Could not get canvas context"));
          return;
        }
        // Draw only the top half
        ctx.drawImage(img, 0, 0, width, height, 0, 0, width, height);
        const croppedBase64 = canvas.toDataURL(mimeType).split(',')[1];
        resolve({ base64: croppedBase64, mimeType });
      };
      img.onerror = reject;
      img.src = `data:${mimeType};base64,${base64}`;
    });
  };

  let imageToAnalyze = sourceImage;
  try {
    // Crop the image before analysis
    imageToAnalyze = await cropImage(sourceImage.base64, sourceImage.mimeType);
  } catch (e) {
    console.warn("Failed to crop floorplan image, analyzing full image.", e);
  }

  const prompt = `Đóng vai kiến trúc sư, hãy phân tích mặt bằng này để viết prompt render 3D thật TỐI ƯU và NGẮN GỌN.
    Thông tin: Phòng "${roomType}", phong cách "${roomStyle}".
    
    Yêu cầu phân tích:
    1. Xác định vị trí Cửa Đi và Cửa Sổ (quan trọng để ánh sáng tự nhiên đi vào).
    2. Mô tả vị trí sắp xếp các đồ nội thất chính (Layout) đúng theo hình vẽ.
    3. Chỉ định vật liệu và màu sắc chủ đạo ở mức cơ bản, đúng phong cách (không cần mô tả hoa mỹ).
    
    Kết quả trả về là một đoạn văn mô tả liền mạch bằng tiếng Việt, không dùng gạch đầu dòng. KHÔNG bắt đầu bằng cụm từ cố định, hãy mô tả ngay vào nội dung.`;

  const response = await getAIClientWithKey().models.generateContent({
    model: 'gemini-2.5-flash',
    contents: {
      parts: [
        { inlineData: { data: imageToAnalyze.base64, mimeType: imageToAnalyze.mimeType } },
        { text: prompt },
      ],
    },
  });

  return response.text || "";
};

export const analyzeMasterplan = async (sourceImage: SourceImage): Promise<string> => {
  const prompt = `Đóng vai kiến trúc sư quy hoạch, hãy phân tích bản vẽ mặt bằng tổng thể (masterplan) này để viết prompt render 3D. 
    Yêu cầu:
    1. Viết một đoạn mô tả tổng quan về bối cảnh, môi trường và không gian.
    2. Liệt kê chi tiết các phân khu chức năng chính có trong bản vẽ. Bắt buộc sử dụng gạch đầu dòng (-) cho mỗi phân khu và xuống dòng rõ ràng (ví dụ: - Khu nhà ở...).
    Văn phong chuyên nghiệp, tập trung vào hình khối và không gian kiến trúc.
    Kết quả bắt đầu bằng: "Ảnh phối cảnh tổng thể..."`;

  const response = await getAIClientWithKey().models.generateContent({
    model: 'gemini-2.5-flash',
    contents: {
      parts: [
        { inlineData: { data: sourceImage.base64, mimeType: sourceImage.mimeType } },
        { text: prompt },
      ],
    },
  });

  return response.text || "";
};

export const analyze3DFloorplan = async (
  sourceImage: SourceImage,
  buildingStyle: string,
  designStyle: string,
  lighting: string,
  viewType: string = 'Isometric'
): Promise<string> => {
  let perspectiveDesc = "";
  if (viewType === 'Top-down') {
    perspectiveDesc = `Top-down 3D floor plan visualization of a high-end modern ${buildingStyle}. The perspective is a straight-down aerial view showing the layout clearly.`;
  } else {
    perspectiveDesc = `Isometric 3D floor plan visualization of a high-end modern ${buildingStyle}. The perspective is an aerial cut-away view showing all rooms clearly.`;
  }

  const prompt = `You are an expert architectural visualizer. I provide a 2D floorplan image. 
    User selections:
    - Building Type: ${buildingStyle}
    - Design Style: ${designStyle}
    - Lighting: ${lighting}
    - View Type: ${viewType}

    Your task is to analyze the image and generate a structured prompt for creating a 3D floorplan render.
    
    Follow this EXACT output format:
    "${perspectiveDesc}
    
    Rooms to include: [Analyze the floorplan and list rooms visible, e.g., living room with sofa, bedroom with double bed, bathroom with tub...]
    
    Exterior: [Analyze the floorplan. If there are balconies, gardens, or terraces, describe them here. If none, write 'None'.]
    
    Style: [Combine the user selected '${designStyle}' with specific details you see or infer, e.g., ${designStyle} style with wooden floors and neutral colors...]"
    
    Do not add any other text. Fill in the brackets based on your visual analysis of the floorplan.`;

  const response = await getAIClientWithKey().models.generateContent({
    model: 'gemini-2.5-flash',
    contents: {
      parts: [
        { inlineData: { data: sourceImage.base64, mimeType: sourceImage.mimeType } },
        { text: prompt },
      ],
    },
  });

  return response.text || "";
};

export const colorizeFloorplan = async (sourceImage: SourceImage, stylePrompt: string, modelConfig: ModelConfig): Promise<string[]> => {
  const prompt = `You are an expert architectural illustrator. I have a 2D floorplan drawing (lines, black and white). 
    Your task is to colorize this floorplan based on the following style: "${stylePrompt}".
    
    CRITICAL INSTRUCTIONS:
    - You MUST maintain the EXACT layout, lines, and structure of the original floorplan. Do NOT add or remove walls/furniture.
    - Viewpoint: Top-down 2D.
    - Apply realistic or artistic textures to floors (wood, tile, carpet) and furniture.
    - Add shadows to give depth (ambient occlusion) but keep it a 2D plan.
    - The output should be a high-quality colored presentation floorplan.`;

  return await generateImages(sourceImage, prompt, 'floorplan', 2, 'Auto', null, false, true, false, modelConfig);
};

export const generateArchitecturalAsset = async (
  sourceImage: SourceImage,
  assetType: 'board' | 'overall' | 'layout' | 'interior_moodboard' | 'layout_2',
  style: string,
  modelConfig: ModelConfig
): Promise<string | null> => {
  let systemInstruction = "";

  switch (assetType) {
    case 'board':
      systemInstruction = `You are an expert architectural presentation designer.
            Task: Create a high-quality "Architectural Presentation Board" (Dàn trang kiến trúc) based on the provided building image.
            Style: ${style} (e.g., Minimalist, Competition, Technical).
            
            Layout Requirements:
            - The final image must look like a professionally composed A1 or A0 presentation board.
            - It MUST include the main perspective view of the building (based on the input).
            - It MUST include diagrammatic overlays or smaller secondary views (e.g., a small map, a concept diagram) arranged artistically around the main view.
            - Include placeholder architectural text/descriptions in a clean font layout.
            - Background: Clean white or light gray, typically used in architectural competitions.
            - The overall composition should be balanced, elegant, and communicative.`;
      break;

    case 'overall':
      systemInstruction = `You are an expert architectural presentation designer.
            Task: Create a high-quality "Overall" architectural poster (A1 Vertical ratio).
            Target Style: ${style}.

            Design Guidelines:
            - Adapts strictly to the "${style}" aesthetic for background, fonts, and color palette.
            - If the style is "Watercolor", use textured paper backgrounds and soft washes.
            - If "Blueprint", use technical blue/white lines.
            - If "Minimalist", use ample whitespace and clean typography.
            - Content: One large, dominant 3D render of the building (based on input), accompanied by a title block and 1-2 small conceptual diagrams.
            - The composition must be balanced and professional.`;
      break;

    case 'layout':
      systemInstruction = `You are an expert architectural presentation designer.
            Task: Create a detailed "Layout" competition board (Complex arrangement).
            Target Style: ${style}.

            Structure (Strictly follow, but adapt visuals to style):
            1. Header: Project Title in a font matching the ${style}.
            2. Massing Diagrams (Top Right): Concept evolution steps.
            3. Exploded Axonometric (Middle Left): Breaking down building layers.
            4. Text & Map (Middle Right): Project description and context map.
            5. Section Drawing (Bottom Right): 2D cut through the building.
            6. Main Perspective (Bottom): The hero shot of the building.

            Visual Requirements:
            - Color Palette: MUST match the "${style}" theme. Do not defaults to pink/salmon unless requested.
            - If "Monochrome", use greyscale/black & white.
            - If "Photorealistic", use realistic textures for diagrams.
            - The board should look like a cohesive submission for a high-end architectural competition in the requested style.`;
      break;

    case 'interior_moodboard':
      systemInstruction = `Advanced interior design presentation board showcasing a cohesive moodboard and a curated material palette, seamlessly integrated with a balanced color scheme derived from the input image.
The layout includes a clear isometric view, detailed floor plan, and selected section cuts to illustrate spatial organization, proportions, and vertical relationships.
Furniture, lighting, and décor elements are carefully selected and annotated to reflect functionality, style, and material authenticity.
All components are arranged in a well-structured, architectural layout with precise alignment and visual hierarchy.
The background color is subtly tinted and harmonized with the dominant tones of the reference image, avoiding pure white to enhance depth and visual comfort.
Overall style is clean, minimal, and professional, suitable for high-end interior concept boards, client presentations, and competition submissions`;
      break;

    case 'layout_2':
      systemInstruction = `Tạo một bảng trình bày kiến trúc (architectural presentation board) sử dụng thiết kế của tòa nhà này. Tạo các bản vẽ đặc trưng gồm: mặt bằng, mặt cắt, phối cảnh trục đo axonometric và 5 sơ đồ diễn tiến khối (massing evolution) từng bước. Tạo thêm các cảnh khác, nội thất, mặt đứng và khiến bảng trình bày trở nên mạch lạc và thu hút bằng bố cục và phần chữ được sắp xếp hợp lý.`;
      break;
  }

  const results = await generateImages(
    sourceImage,
    systemInstruction,
    'exterior', // Generic type
    1,
    'Auto',
    null,
    false,
    true, // useRawPrompt = true to force our specific instruction
    false,
    modelConfig
  );

  return results.length > 0 ? results[0] : null;
};

export const generateStoryboardGrid = async (env: SourceImage, char: SourceImage, modelConfig: ModelConfig): Promise<string | null> => {
  const { client, model } = await getAIClient(modelConfig.usePro);
  const prompt = `Use the uploaded images as visual references.
Automatically generate a 3x3 cinematic storyboard grid (9 panels).
Keep the same main character, outfit, face, and architecture style across all panels.
Layout rules:
Panel 1: Wide shot – full environment scale.
Panel 2: Close-up portrait – face detail.
Panel 3: Medium shot – character in motion.
Panel 4: Over-the-shoulder shot – looking into the scene.
Panel 5: Hero shot – character centered.
Panel 6: Low-angle shot – cinematic perspective.
Panel 7: Side profile shot – subtle motion.
Panel 8: Full-body shot – character sitting or standing in the interior.
Panel 9: Detail shot – key visual element.
Output as ONE image divided into a clean 3x3 grid. Photorealistic 8K quality. No text, no watermark.`;

  const response = await client.models.generateContent({
    model,
    contents: {
      parts: [
        { inlineData: { data: env.base64, mimeType: env.mimeType } },
        { inlineData: { data: char.base64, mimeType: char.mimeType } },
        { text: prompt }
      ]
    },
    config: { responseModalities: [Modality.IMAGE] }
  });
  return extractBase64Image(response);
};

export const labelStoryboardGrid = async (gridBase64: string): Promise<string | null> => {
  const response = await getAIClientWithKey().models.generateContent({
    model: 'gemini-2.5-flash-image',
    contents: {
      parts: [
        { inlineData: { data: gridBase64.split(',')[1], mimeType: 'image/png' } },
        { text: "Hãy đánh số thứ tự trên hình ảnh từ 1 tới 9 theo thứ tự từ trái sang phải, trên xuống dưới bằng màu trắng rõ nét ở góc mỗi khung hình." }
      ]
    },
    config: { responseModalities: [Modality.IMAGE] }
  });
  return extractBase64Image(response);
};

export const extractStoryboardPanel = async (numberedGrid: string, index: number, modelConfig: ModelConfig): Promise<string | null> => {
  const { client, model } = await getAIClient(modelConfig.usePro);
  const positions = ["Top-Left", "Top-Center", "Top-Right", "Middle-Left", "Center", "Middle-Right", "Bottom-Left", "Bottom-Center", "Bottom-Right"];

  const prompt = `You are a high-precision image extraction expert.
Extract the exact panel labeled with the number "${index}" from this 3x3 grid.
This panel is at the ${positions[index - 1]} position.
Reconstruct it as a high-quality standalone cinematic render.
CRITICAL: Match character appearance, lighting, and architecture perfectly.
IMPORTANT: Do NOT include the number label "${index}" in the final standalone image.`;

  const response = await client.models.generateContent({
    model,
    contents: {
      parts: [
        { inlineData: { data: numberedGrid.split(',')[1], mimeType: 'image/png' } },
        { text: prompt }
      ]
    },
    config: { responseModalities: [Modality.IMAGE] }
  });
  return extractBase64Image(response);
};

export const generate4x4Grid = async (source: SourceImage, modelConfig: ModelConfig): Promise<string | null> => {
  const { client, model } = await getAIClient(modelConfig.usePro);
  const prompt = `Use the uploaded image as the single visual reference.
Analyze and preserve the exact architectural design, form, proportions, materials, and landscape context of the building.
Generate 16 cinematic architectural images of the SAME building, each from a different professional viewpoint.
Arrange the 16 images into a clean 4x4 grid layout.
No text, no titles, no labels, no captions, no watermarks, no borders.
Photorealistic architectural visualization, cinematic lighting, realistic materials, professional camera composition, ultra-detailed.`;

  const response = await client.models.generateContent({
    model,
    contents: {
      parts: [
        { inlineData: { data: source.base64, mimeType: source.mimeType } },
        { text: prompt }
      ]
    },
    config: { responseModalities: [Modality.IMAGE] }
  });
  return extractBase64Image(response);
};

export const label4x4Grid = async (gridBase64: string): Promise<string | null> => {
  const response = await getAIClientWithKey().models.generateContent({
    model: 'gemini-2.5-flash-image',
    contents: {
      parts: [
        { inlineData: { data: gridBase64.split(',')[1], mimeType: 'image/png' } },
        { text: "Hãy đánh số thứ tự trên hình ảnh từ 1 tới 16 theo thứ tự từ trái sang phải, trên xuống dưới bằng màu trắng rõ nét ở góc mỗi khung hình." }
      ]
    },
    config: { responseModalities: [Modality.IMAGE] }
  });
  return extractBase64Image(response);
};

export const extract4x4Panel = async (numberedGrid: string, index: number, modelConfig: ModelConfig): Promise<string | null> => {
  const { client, model } = await getAIClient(modelConfig.usePro);
  const prompt = `You are an expert image extraction AI. 
The provided image is a 4x4 grid consisting of 16 distinct panels, each labeled with a white number from 1 to 16.
TASK: Extract the panel labeled with the number "${index}".
Reconstruct this specific panel as a high-quality, standalone, full-sized architectural render.
CRITICAL: Maintain 100% fidelity to the building design, lighting, and composition from that specific panel.
IMPORTANT: Do NOT include the number label "${index}" in the final output. The resulting image must be clean.`;

  const response = await client.models.generateContent({
    model,
    contents: {
      parts: [
        { inlineData: { data: numberedGrid.split(',')[1], mimeType: 'image/png' } },
        { text: prompt }
      ]
    },
    config: { responseModalities: [Modality.IMAGE] }
  });
  return extractBase64Image(response);
};