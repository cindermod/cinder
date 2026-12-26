// Exports are served by nginx. Keep identical site inputs byte-for-byte stable.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export default {
  output: 'export',
  images: { unoptimized: true },
  devIndicators: false,
  generateBuildId: async () => {
    const hash = createHash('sha256');
    for (const dir of ['admin', 'app', 'components', 'course', 'generated', 'public']) {
      const files = readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => join(f.parentPath, f.name))
        .sort();
      for (const file of files) hash.update(file).update(readFileSync(file));
    }
    return hash.update(readFileSync('package-lock.json')).digest('hex').slice(0, 20);
  },
};
