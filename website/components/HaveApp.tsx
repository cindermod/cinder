type Props = { name: string; yes: string; no: string; children: [React.ReactNode, React.ReactNode] };

// The installer needs Discord's new app, and the PowerShell command gets it. So the page asks first and favors neither.
// Once the installer gets the app itself, this question can go. Without scripts both ways show, each below its heading.
// yes and no are the ids of the two answers. The children are what to do for yes, and for no.
export default function HaveApp({ name, yes, no, children }: Props) {
  return (
    <fieldset className="methods asks">
      <legend>Do you already have Discord’s new app?</legend>
      <p>
        To check, press <kbd>Win</kbd> <kbd>R</kbd>, type <code>%LOCALAPPDATA%\Discord</code> and press{' '}
        <kbd>Enter</kbd>. If you see a folder whose name starts with “phoenix-”, you have the app.
      </p>
      <input className="sr" type="radio" name={name} id={yes} autoComplete="off" />
      <label htmlFor={yes}>
        Yes<small>Download the Windows installer.</small>
      </label>
      <input className="sr" type="radio" name={name} id={no} autoComplete="off" />
      <label htmlFor={no}>
        No, or I’m not sure<small>Use PowerShell. It also downloads the app for you.</small>
      </label>
      <div className="method-main">
        <h3 className="asks-heading">If you have Discord’s new app</h3>
        {children[0]}
      </div>
      <div className="method-alt">
        <h3 className="asks-heading">If you don’t have it or aren’t sure</h3>
        {children[1]}
      </div>
    </fieldset>
  );
}
