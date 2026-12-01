/** Under a list a patch writes as `{ append: [...] }`: its entries add to the base's list rather than replace it. */
export function AppendCaption() {
  return (
    <p className="font-sans text-xs text-muted-foreground" data-testid="append-caption">
      {"Added to the base's list"}
    </p>
  );
}
