import OpenLinked from './OpenLinked';

export default function Questions() {
  return (
    <section className="rail late" id="questions">
      <h2>Questions</h2>
      <OpenLinked />
      <details id="phoenix">
        <summary>What is Discord Phoenix?</summary>
        <p>
          It’s Discord’s app, rebuilt in the programming language Rust. It’s a native app instead of a web page in a
          window. Some people call it Project Phoenix or Discord’s Rust client. Cinder is made only for this app.
        </p>
      </details>
      <details id="get-phoenix">
        <summary>How do I get Discord Phoenix?</summary>
        <p>
          That’s up to Discord. Nitro subscribers get early access first, and Discord says everyone will get the app
          once it’s ready.{' '}
          <a href="https://support.discord.com/hc/en-us/articles/45653406599575-How-to-Try-Discord-Phoenix-with-Nitro-Early-Access">
            Discord’s help page
          </a>{' '}
          shows you how to switch.
        </p>
        <p>
          On Windows and Linux, Cinder’s installer can download the app from Discord for you. If your account doesn’t have access
          yet, read <a href="#access">Do I need access to Discord’s new app?</a>
        </p>
      </details>
      <details>
        <summary>Is Cinder safe, or can I get banned?</summary>
        <p>
          You could get banned, as with any client mod. Discord’s Terms of Service don’t allow modified clients, so
          using Cinder puts your account at risk. If you can’t afford to lose your account, don’t use Cinder with it.
        </p>
        <a className="textlink" href="/security">
          What Cinder and its plugins can do
        </a>
      </details>
      <details id="access">
        <summary>Do I need access to Discord’s new app?</summary>
        <p>
          Cinder needs that app, but Discord only gives some accounts access to it. If yours isn’t one of them, you’ll
          see “No Access” after you sign in.
        </p>
        <p>
          On Windows, Cinder changes that check in its own copy of Discord. On Linux, it changes it in memory each time
          Discord starts. This doesn’t work with every version of Discord. If it doesn’t work with yours, you’ll still
          see “No Access”.
        </p>
        <p>If you don’t want Cinder to change the check, you can say no:</p>
        <ul>
          <li>In the installer window, untick “Let me in where Discord shows ‘No Access’”.</li>
          <li>In PowerShell, answer no when it asks.</li>
          <li>
            On Linux, run <code>~/.local/bin/cinder --app-access off</code> after installing.
          </li>
        </ul>
        <p>
          On Mac, Cinder doesn’t change the check. Either way, your regular Discord app keeps working.
        </p>
        <a className="textlink" href="/security">
          What changes on your computer
        </a>
      </details>
      <details>
        <summary>Is it like Vencord?</summary>
        <p>
          Cinder is based on Vencord, and many of its plugins come from there. It’s a separate project, made for
          Phoenix, Discord’s native desktop app. You can bring your settings with you, because Cinder can read a
          settings file from Vencord.
        </p>
        <a className="textlink" href="/vencord">
          Vencord plugins on Discord Phoenix
        </a>
      </details>
      <details>
        <summary>Does it change my normal Discord?</summary>
        <p>
          Discord’s own files stay as they are. On Windows and Mac, Cinder works as a patcher: it changes its own copy of
          Discord. On Linux, Cinder loads when you start Discord through its launcher.
        </p>
        <p>
          On Windows and Mac, Discord will ask you to sign in once, because Cinder’s copy can’t see your login. Your
          regular Discord stays signed in.
        </p>
        <p>
          On Windows, your usual Discord icon will open Discord with Cinder. If you’d rather keep that icon for regular
          Discord, choose Alongside when you install Cinder, and it’ll get its own icon. If you uninstall Cinder,
          everything goes back to the way it was.
        </p>
      </details>
      <details>
        <summary>What if Discord updates?</summary>
        <p>
          Cinder checks the new version and gets ready for it. If Cinder doesn’t support it yet, you can use regular
          Discord until it does.
        </p>
        <a className="textlink" href="#updates">
          What happens when Discord updates
        </a>
      </details>
      <details>
        <summary>How do I remove it?</summary>
        <p>
          On Windows, open Settings, then Apps, then Installed apps, and uninstall Cinder there. You can also
          choose Uninstall in the installer. Your settings are kept unless you choose to delete them too.
        </p>
        <p>
          On Linux, quit Discord, open a terminal and run <code>~/.local/bin/cinder --uninstall</code>. It keeps your
          settings too.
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
