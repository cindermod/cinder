import Download from './Download';
import release from './release.json';

// The installer of the released version, everywhere from the same values.
export default function Installer() {
  return (
    <Download
      version={release.version}
      address={release.installer}
      size={release.installerSize}
      sha256={release.installerSha256}
      page={`${release.github}/tag/v${release.version}`}
    />
  );
}
