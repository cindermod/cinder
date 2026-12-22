// Whether a message can be kept from going out. Phones can, in the same place as message.send, so the two are always
// there together. The desktop core can't everywhere (docs/host-contract.md).
export default () => ({ as: "message.send" });
