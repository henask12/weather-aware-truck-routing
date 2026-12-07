from django.http import HttpRequest, HttpResponseBase
from django.middleware.gzip import GZipMiddleware


class GZipExceptStreamsMiddleware(GZipMiddleware):
    """Gzip as usual, except the streamed plan (application/x-ndjson).

    Django's gzip holds compressed output until it has a block's worth, so progress lines would
    all arrive at the end. They are a few hundred bytes; the plan inside the last line is the
    only large part, and arriving at once beats arriving compressed.
    """

    def process_response(
        self, request: HttpRequest, response: HttpResponseBase
    ) -> HttpResponseBase:
        if response.get("Content-Type", "").startswith("application/x-ndjson"):
            return response
        return super().process_response(request, response)
