export default function Questions() {
  return (
    <section className="rail late" id="questions">
      <h2>Questions</h2>
      <details>
        <summary>Can I get banned?</summary>
        <p>
          It’s possible. Using a modified client is against Discord’s Terms of Service and can put your account at
          risk. That goes for every client mod, and nobody can take the risk away from you. If you can’t afford to
          lose your account, don’t use Cinder with it.
        </p>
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
          Discord’s own files stay as they are. On Windows and Mac, Cinder runs its own copy, so you sign in there
          once more. On Linux it loads when you start Discord through Cinder’s launcher.
        </p>
        <p>
          The Windows installer adds a separate Cinder shortcut. The PowerShell command makes your usual Discord
          shortcut open Cinder, unless you tell it not to. Uninstalling puts the shortcuts back.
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
          All ways, for every system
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
