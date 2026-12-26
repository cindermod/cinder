/** A plugin's name as people write it: "MessageLogger" is "Message Logger", "CopyUserURLs" is "Copy User URLs". */
export const spelled = (name) =>
  name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z](?!s(?:[A-Z]|$))[a-z])/g, '$1 $2');
