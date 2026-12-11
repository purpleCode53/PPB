import { nativeImage, type NativeImage } from 'electron'
import type { AiAttachment } from '@shared/types'
import { t } from '../i18n'

/** An image as the CLI agents take it: base64 bytes plus their media type. */
export interface AiImage {
  mediaType: 'image/png' | 'image/jpeg'
  /** Base64, no data: prefix. */
  data: string
}

/**
 * Model input limits are far below a full-page capture (up to 16384px tall, 2× on Retina), and
 * the models downscale big images until text is unreadable. So captures are scaled to this width
 * and long pages are cut top-to-bottom into tiles of at most this height.
 */
const MAX_WIDTH = 1280
const TILE_HEIGHT = 1280
const MAX_TILES = 6
/** Keep each image well under the APIs' ~5MB per-image limit (base64 grows it by a third). */
const MAX_BYTES = 3_500_000
const THUMB_WIDTH = 160
const THUMB_MAX_HEIGHT = 200

/**
 * Captures handed to the AI panel, kept in memory by id until sent (or removed, or the chat is
 * reset). The renderer only ever holds ids and thumbnails: no file paths, nothing written to disk.
 */
const pending = new Map<number, AiImage[]>()
let nextId = 1

export function attachImage(png: Buffer): AiAttachment {
  const image = nativeImage.createFromBuffer(png)
  if (image.isEmpty()) throw new Error(t('ai.captureEmpty'))
  const tiles = toTiles(image)
  const id = nextId++
  pending.set(id, tiles)
  const { width, height } = image.getSize()
  return { id, thumbnail: new Uint8Array(thumbnail(image).toPNG()), width, height, parts: tiles.length }
}

/** Removes the attachments from the store and returns their images, in the given order. */
export function takeAttachments(ids: readonly number[]): AiImage[] {
  const images: AiImage[] = []
  for (const id of ids) {
    const tiles = pending.get(id)
    if (!tiles) throw new Error(t('ai.attachmentMissing'))
    pending.delete(id)
    images.push(...tiles)
  }
  return images
}

export function discardAttachment(id: number): void {
  pending.delete(id)
}

export function clearAttachments(): void {
  pending.clear()
}

/** A line for the prompt so the agent knows what the images are. */
export function imageNote(count: number): string {
  return count === 1
    ? '[첨부: 사용자가 브라우저에서 캡처한 화면 이미지 1장]' // i18n-ignore: told to the agent
    : `[첨부: 사용자가 브라우저에서 캡처한 화면 이미지 ${count}장. 긴 페이지를 위에서 아래 순서로 나눈 것]` // i18n-ignore: told to the agent
}

function toTiles(image: NativeImage): AiImage[] {
  const { width, height } = image.getSize()
  let scale = Math.min(1, MAX_WIDTH / width)
  // Too long even in tiles: shrink further so it fits in MAX_TILES.
  if (height * scale > TILE_HEIGHT * MAX_TILES) scale = (TILE_HEIGHT * MAX_TILES) / height
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  const scaled = scale < 1 ? image.resize({ width: w, height: h, quality: 'best' }) : image
  const tiles: AiImage[] = []
  for (let y = 0; y < h; y += TILE_HEIGHT) {
    const part = h <= TILE_HEIGHT ? scaled : scaled.crop({ x: 0, y, width: w, height: Math.min(TILE_HEIGHT, h - y) })
    tiles.push(encode(part))
  }
  return tiles
}

/** PNG keeps text crisp; JPEG only when a tile would be too big as PNG. */
function encode(image: NativeImage): AiImage {
  const png = image.toPNG()
  if (png.length <= MAX_BYTES) return { mediaType: 'image/png', data: png.toString('base64') }
  return { mediaType: 'image/jpeg', data: image.toJPEG(85).toString('base64') }
}

/** The top of the capture, small, for the chip and the chat. */
function thumbnail(image: NativeImage): NativeImage {
  const { width, height } = image.getSize()
  const cropHeight = Math.min(height, Math.round((width * THUMB_MAX_HEIGHT) / THUMB_WIDTH))
  const top = cropHeight < height ? image.crop({ x: 0, y: 0, width, height: cropHeight }) : image
  return top.resize({ width: THUMB_WIDTH, quality: 'good' })
}
