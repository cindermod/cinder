'use client';
import { useEffect, useRef, useState } from 'react';
import Copy from './Copy';
import { checkFile, sizeText } from './fileCheck.mjs';

type State = '' | 'checking' | 'original' | 'different' | 'other' | 'unreadable' | 'several';
type Props = { version: string; address: string; size: number; sha256: string; page: string };

const hasFiles = (event: React.DragEvent) => event.dataTransfer.types.includes('Files');

// The installer with its checksum. Everything but the check of a file works without scripts.
export default function Download({ version, address, size, sha256, page }: Props) {
  const name = address.slice(address.lastIndexOf('/') + 1);
  const [ready, setReady] = useState(false);
  const [over, setOver] = useState(false);
  const [state, setState] = useState<State>('');
  const [picked, setPicked] = useState('');
  const latest = useRef(0);
  useEffect(() => setReady(!!globalThis.crypto?.subtle), []);

  async function check(files: FileList | null) {
    if (!files?.length) return;
    const turn = ++latest.current;
    setPicked(files.length === 1 ? files[0].name : '');
    if (files.length > 1) return setState('several');
    setState('checking');
    const result = await checkFile(files[0], { name, size, sha256 });
    // A slow answer about an earlier file must not stand beside the name of a later one.
    if (turn === latest.current) setState(result as State);
  }

  const says: Record<State, React.ReactNode> = {
    '': '',
    checking: 'Checking...',
    original: <strong>This is the original installer.</strong>,
    different: (
      <>
        <strong>This file is different.</strong> Choose {name} or download a new copy.
      </>
    ),
    other: (
      <>
        <strong>This isn’t the installer.</strong> Choose {name}.
      </>
    ),
    unreadable: (
      <>
        <strong>This file couldn’t be read,</strong> so it wasn’t checked. Please choose it again.
      </>
    ),
    several: (
      <>
        <strong>You chose more than one file.</strong> Choose only the installer.
      </>
    ),
  };

  return (
    <div
      className="download"
      data-over={over || undefined}
      onDragOver={(event) => {
        if (!ready || !hasFiles(event)) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        if (!ready || !hasFiles(event)) return;
        event.preventDefault();
        setOver(false);
        check(event.dataTransfer.files);
      }}
    >
      <div className="download-file">
        <img src="/static/spark.svg" alt="" width="48" height="48" />
        <div>
          <strong>{name}</strong>
          <p>{`Cinder ${version} · Windows x64 · ${sizeText(size)}`}</p>
        </div>
      </div>
      <a className="big-button" href={address}>
        Download the installer
      </a>
      <a className="textlink" href={page}>
        Download it from GitHub instead
      </a>
      <div className="download-sum">
        <h4>SHA-256</h4>
        <Copy text={sha256} label="Copy the SHA-256 checksum" />
        <p>This checksum shows whether your download is complete and unchanged. GitHub’s release page shows the same one after “sha256:”.</p>
      </div>
      <div className="download-check" hidden={!ready}>
        <h4>Check your download</h4>
        <p>Choose the file you downloaded, or drop it on this card. It stays on your PC.</p>
        <label>
          <input
            className="sr"
            type="file"
            accept=".exe"
            onChange={(event) => {
              check(event.target.files);
              event.target.value = ''; // so that the same name can be picked again after a new download
            }}
          />
          Choose the file
        </label>
        <div className="download-result" role="status" data-result={state || undefined}>
          {state && (
            <p>
              {says[state]}
              {picked && <small>{picked}</small>}
            </p>
          )}
        </div>
      </div>
      <details>
        <summary>Check it yourself with PowerShell</summary>
        <p>Paste this command into PowerShell. It should show the same SHA-256 checksum as this card, but in capital letters.</p>
        <Copy text={`Get-FileHash "$HOME\\Downloads\\${name}"`} label="Copy the command that shows the checksum" />
        <p>If you saved the file somewhere else, change the path in the command.</p>
      </details>
    </div>
  );
}
