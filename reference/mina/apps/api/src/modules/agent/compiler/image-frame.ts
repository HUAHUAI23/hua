/**
 * Width / height of the image a task will produce, read from its prepared params: an explicit
 * `aspectRatio` ("16:9") or a pixel `size` / `imageSize` ("1536x1024"). Named sizes such as
 * "2K" or "auto" do not state a shape, so the ratio is unknown.
 */
export const imageFrameRatio = (params: Record<string, unknown>): number | undefined => {
  const ratio = typeof params.aspectRatio === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(params.aspectRatio) : null
  if (ratio) return Number(ratio[1]) / Number(ratio[2])
  for (const value of [params.size, params.imageSize]) {
    const pixels = typeof value === 'string' ? /^\s*(\d+)\s*[x×*]\s*(\d+)\s*$/i.exec(value) : null
    if (pixels) return Number(pixels[1]) / Number(pixels[2])
  }
  return undefined
}

/**
 * How a character's main reference is laid out on the canvas the image model will produce.
 * A landscape frame (4:3 or wider) holds a three-view turnaround plus a face close-up side by
 * side; a portrait, square or unknown frame is too narrow for four panels, so it holds one
 * full-body view plus a face close-up.
 */
export type CharacterSheetLayout = 'turnaround_with_face' | 'full_body_with_face'

export const characterSheetLayout = (frameRatio: number | undefined): CharacterSheetLayout =>
  frameRatio !== undefined && frameRatio >= 4 / 3 ? 'turnaround_with_face' : 'full_body_with_face'
