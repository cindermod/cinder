import OpenLinked from './OpenLinked';

export default function Questions() {
  return (
    <section className="rail late" id="questions">
      <h2>Questions</h2>
      <OpenLinked />
      <details>
        <summary>Can I get banned?</summary>
        <p>
          It’s possible, with every client mod. Discord’s Terms of Service don’t allow modified clients, so your
          account is at risk. If you can’t afford to lose it, don’t use Cinder with it.
        </p>
      </details>
      <details id="access">
        <summary>Do I need access to Discord’s new app?</summary>
        <p>
          Cinder needs that app, and Discord opens it to some accounts only. Other accounts see “No Access” after
          signing in.
        </p>
        <p>
          On Windows, Cinder changes that check in its own copy of Discord. This doesn’t fit every version of
          Discord. Where it doesn’t, you still see “No Access”.
        </p>
        <p>Don’t want that? Say no while you install:</p>
        <ul>
          <li>In the installer window, untick “Let me in where Discord shows ‘No Access’”.</li>
          <li>In PowerShell, answer no when it asks.</li>
        </ul>
        <p>On Mac and Linux, Cinder doesn’t change the check. Your regular Discord app keeps working either way.</p>
        <a className="textlink" href="/security">
          What changes on your computer
        </a>
      </details>
      <details>
        <summary>Is it like Vencord?</summary>
        <p>
          Cinder is based on Vencord, and many of its plugins come from there. It’s a separate project, made for
          Phoenix, Discord’s native desktop app. You can bring your settings: Cinder reads a settings file from
          Vencord.
        </p>
        <a className="textlink" href="/project">
          Where Cinder comes from
        </a>
      </details>
      <details>
        <summary>Does it change my normal Discord?</summary>
        <p>
          Discord’s own files stay as they are. On Linux, Cinder loads when you start Discord through its launcher.
        </p>
        <p>
          On Windows and Mac, Discord will ask you to sign in once. Cinder uses its own copy of Discord, and that copy
          can’t see your login. Your regular Discord stays signed in.
        </p>
        <p>
          On Windows, your usual Discord icon opens Discord with Cinder afterwards. If you’d rather keep it, choose
          Alongside while installing: Cinder then gets its own icon. Uninstalling puts everything back.
        </p>
      </details>
      <details>
        <summary>What if Discord updates?</summary>
        <p>
          Cinder checks the new version and gets ready for it. If it doesn’t fit yet, you can use regular Discord
          until it does. <a href="#updates">Here are the steps</a>.
        </p>
      </details>
      <details>
        <summary>How do I remove it?</summary>
        <p>
          On Windows, open Settings, then Apps, then Installed apps, and uninstall Cinder there. Or choose Uninstall
          in the installer. Your settings are kept, unless you choose to delete them too.
        </p>
        <a className="textlink" href="/install#remove">
          All ways to remove it
        </a>
      </details>
      <details>
        <summary>Is it free?</summary>
        <p>
          Yes. Cinder is free software under the GNU GPL, version 3 or later. You can use it, read the code, change
          it and pass it on.
        </p>
      </details>
    </section>
  );
}
