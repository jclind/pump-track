// More to load: the total says so, or, with no total, the page came back full.
export const hasMoreResults = (
  totalResults: number | null,
  loaded: number,
  page: { length: number },
  pageSize: number,
) => (totalResults === null ? page.length >= pageSize : totalResults > loaded);
