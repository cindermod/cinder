import Copy from './Copy';
import release from './release.json';

// A blocked Copy button still looks successful to the page, so this says it beforehand.
export default function PowerShellCommand({ command = release.powershell, label = 'Copy the PowerShell command' }) {
  return (
    <>
      <Copy text={command} label={label} />
      <p className="blockers">
        Ad blockers may stop this Copy button, because scams use commands like this too. You can select the command
        yourself, or <a href={release.powershell.split(' ')[1]}>read the script</a> first.
      </p>
    </>
  );
}
