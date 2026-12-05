/** Test only: one address in front of both Workers (run together by `wrangler dev -c … -c …`). inv.localhost → Marlon
 *  Inventory, anything else → Marlon. Never deployed. */
export default {
  fetch(request, env) {
    const inv = new URL(request.url).hostname.startsWith("inv.") || request.headers.get("x-app") === "inv";
    return (inv ? env.INVW : env.MW).fetch(request);
  },
};
