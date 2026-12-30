/** What PayPal's token and signature endpoints answer; undefined for any other URL. */
export function paypalApiResponse(url: unknown, verification: 'SUCCESS' | 'FAILURE'): Response | undefined {
  const target = String(url);
  if (target.endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
  if (target.endsWith('/verify-webhook-signature')) return Response.json({ verification_status: verification });
  return undefined;
}
