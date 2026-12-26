// What the page says about a file that the reader picked. Only 'original' is good news.

// As Windows, Edge and GitHub show it. The number and its unit stay on one line.
export const sizeText = (bytes) => `${(bytes / 1024 ** 2).toFixed(1)}\u00a0MB`;

const base = (name) => name.replace(/\.[^.]*$/, '').toLowerCase();

async function sha256(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function checkFile(file, wanted) {
  try {
    // The size alone gives away an unfinished download, and a huge file never gets into memory.
    if (file.size === wanted.size && (await sha256(file)) === wanted.sha256) return 'original';
  } catch {
    return 'unreadable';
  }
  // Nobody should delete a photo because they picked the wrong file. The right size with another content is no photo.
  return file.size === wanted.size || file.name.toLowerCase().startsWith(base(wanted.name)) ? 'different' : 'other';
}
