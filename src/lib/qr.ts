import jsQR from 'jsqr';

/**
 * Reading a QR code on the device. The pixels go from the camera or the picture
 * to a canvas in memory, never to a file or to the network.
 *
 * Imported on demand by the scanner: the decoder is of no use to the web build,
 * nor to a phone that is already paired.
 */

/**
 * The code in what the camera shows right now. The frame is drawn small: a code
 * held in front of a phone fills the picture, and decoding a full frame would
 * freeze the preview.
 */
export function readFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): string | undefined {
	return decode(video, video.videoWidth, video.videoHeight, 640, canvas);
}

/** The code in a picture: a photograph of the screen, or a screenshot. */
export async function readPicture(file: Blob): Promise<string | undefined> {
	const image = await createImageBitmap(file).catch(() => undefined);
	if (!image) return undefined;
	try {
		return decode(image, image.width, image.height, 1600, document.createElement('canvas'));
	} finally {
		image.close();
	}
}

function decode(
	source: CanvasImageSource,
	sourceWidth: number,
	sourceHeight: number,
	longest: number,
	canvas: HTMLCanvasElement
): string | undefined {
	if (!sourceWidth || !sourceHeight) return undefined;
	const scale = Math.min(1, longest / Math.max(sourceWidth, sourceHeight));
	const width = Math.max(1, Math.round(sourceWidth * scale));
	const height = Math.max(1, Math.round(sourceHeight * scale));
	if (canvas.width !== width || canvas.height !== height) {
		canvas.width = width;
		canvas.height = height;
	}
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context) return undefined;
	context.drawImage(source, 0, 0, width, height);
	const { data } = context.getImageData(0, 0, width, height);
	return jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })?.data || undefined;
}
