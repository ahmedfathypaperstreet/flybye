/** No answer came back, as opposed to an answer saying no. Browsers word it differently. */
const isConnectionError = (message: string) =>
  !navigator.onLine || /failed to fetch|load failed|networkerror|network request failed|fetch failed/i.test(message);

/** What to tell the user when a request fails. */
export const errorText = (error: { message: string }) =>
  isConnectionError(error.message)
    ? "You're offline or the connection dropped. Check your connection and try again."
    : error.message;
