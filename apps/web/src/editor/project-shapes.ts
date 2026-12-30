/** The shapes a new project can start in; the size is the exported frame in pixels. */
export const PROJECT_SHAPES = [
  {
    id: 'reel',
    labelKey: 'start.format.reel',
    menuLabelKey: 'start.emptyFormat.reel',
    ratio: '9:16',
    width: 1080,
    height: 1920,
  },
  {
    id: 'portrait',
    labelKey: 'start.format.portrait',
    menuLabelKey: 'start.emptyFormat.portrait',
    ratio: '4:5',
    width: 1080,
    height: 1350,
  },
  {
    id: 'square',
    labelKey: 'start.format.square',
    menuLabelKey: 'start.emptyFormat.square',
    ratio: '1:1',
    width: 1080,
    height: 1080,
  },
  {
    id: 'wide',
    labelKey: 'start.format.wide',
    menuLabelKey: 'start.emptyFormat.wide',
    ratio: '16:9',
    width: 1920,
    height: 1080,
  },
] as const;

export type ProjectShape = (typeof PROJECT_SHAPES)[number];

/** Order shown in the "Start empty" menu: the two most common video shapes first. */
export const EMPTY_MENU_SHAPES: readonly ProjectShape[] = [
  PROJECT_SHAPES[0],
  PROJECT_SHAPES[3],
  PROJECT_SHAPES[1],
  PROJECT_SHAPES[2],
];

/** Order in the Home prompt: widescreen is the default. */
export const PROMPT_SHAPES: readonly ProjectShape[] = [
  PROJECT_SHAPES[3],
  PROJECT_SHAPES[0],
  PROJECT_SHAPES[1],
  PROJECT_SHAPES[2],
];

const distance = (shape: ProjectShape, aspect: number) =>
  Math.abs(Math.log(shape.width / shape.height / aspect));

/** The shape closest to a picture. One exactly between two, such as 4:3, takes the wider. */
export function nearestShape(width: number, height: number): ProjectShape {
  return PROJECT_SHAPES.reduce((best, shape) =>
    distance(shape, width / height) <= distance(best, width / height) + 1e-9 ? shape : best,
  );
}
