export interface ApiEdition {
  withEditionHeaders: (
    init: RequestInit | undefined,
  ) => RequestInit | undefined;
}
