// The search of /docs. It runs in the browser, on the list that comes with the page: [name, where it is from, address, text].
export function find(index, words, most = 14) {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  const score = ([name, from, , text]) => {
    let sum = 0;
    for (const word of wanted) {
      const [own, module, rest] = [name.toLowerCase(), from.toLowerCase(), text.toLowerCase()];
      if (own === word) sum += 100;
      else if (own.startsWith(word)) sum += 60;
      else if (own.includes(word)) sum += 40;
      else if (module.includes(word)) sum += 12;
      else if (rest.includes(word)) sum += 10;
      else return 0;
    }
    return sum;
  };
  return index
    .map((entry) => [score(entry), entry])
    .filter(([points]) => points)
    .sort(([a, x], [b, y]) => b - a || x[0].length - y[0].length)
    .slice(0, most)
    .map(([, entry]) => entry);
}
