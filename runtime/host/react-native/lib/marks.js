// How much or how long, in fixed words: reports "<name>-10", "<name>-100" and so on, each once, when a value first
// gets there. So a long run can be judged afterwards, without a line for each event.
export function marks(cinder, name, steps) {
    let next = 0;
    return value => { while (next < steps.length && value >= steps[next]) cinder.report(`${name}-${steps[next++]}`); };
}
