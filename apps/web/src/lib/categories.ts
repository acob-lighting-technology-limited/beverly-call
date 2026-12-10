/** Names for a contact's category ids. A category deleted since the contact was loaded is simply left out. */
export const categoryLabelList = (ids: string[], categories: { id: string; label: string }[]): string[] =>
  ids.map((id) => categories.find((c) => c.id === id)?.label).filter((x): x is string => !!x)
