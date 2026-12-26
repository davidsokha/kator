/** The shapes a new project can start in; the size is the exported frame in pixels. */
export const PROJECT_SHAPES = [
  { id: 'reel', labelKey: 'start.format.reel', ratio: '9:16', width: 1080, height: 1920 },
  { id: 'portrait', labelKey: 'start.format.portrait', ratio: '4:5', width: 1080, height: 1350 },
  { id: 'square', labelKey: 'start.format.square', ratio: '1:1', width: 1080, height: 1080 },
  { id: 'wide', labelKey: 'start.format.wide', ratio: '16:9', width: 1920, height: 1080 },
] as const;

export type ProjectShape = (typeof PROJECT_SHAPES)[number];

const distance = (shape: ProjectShape, aspect: number) =>
  Math.abs(Math.log(shape.width / shape.height / aspect));

/** The shape closest to a picture. One exactly between two, such as 4:3, takes the wider. */
export function nearestShape(width: number, height: number): ProjectShape {
  return PROJECT_SHAPES.reduce((best, shape) =>
    distance(shape, width / height) <= distance(best, width / height) + 1e-9 ? shape : best,
  );
}
