// What the lines say that are in every plugin. An entry explains every line that starts with its first part.
export const opening = [
  ['import definePlugin', 'Fetches a ready-made piece of Cinder called definePlugin. We need it in the next line.'],
  ['export default definePlugin({', 'Hands your plugin over to Cinder. Everything between this { and the last } belongs to it.'],
];
export const ends = [
  ['});', 'The end of the plugin. It closes the { and the ( from the top.'],
  ['}', 'The end of these instructions. It closes the { above.'],
];
