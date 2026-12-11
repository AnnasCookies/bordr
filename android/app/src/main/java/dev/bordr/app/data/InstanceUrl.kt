package dev.bordr.app.data

import java.net.URI

/**
 * The address of the person's own bordr. Nothing is built in: the app is a
 * frame around whatever instance they type here.
 */
object InstanceUrl {
    private val IPV4 = Regex("""^\d{1,3}(\.\d{1,3}){3}$""")

    /**
     * Tidy what was typed into an origin (plus any base path), or say why not.
     *
     * A bare name is taken as https, which is what `tailscale serve` gives a
     * `*.ts.net` name. A bare IP address or anything with a port is taken as
     * http, which is what bordr serves on its own. Typing the scheme always wins.
     */
    fun normalise(input: String): Result<String> {
        val typed = input.trim()
        if (typed.isEmpty()) return Result.failure(IllegalArgumentException("Enter your bordr address"))
        val withScheme = if (typed.contains("://")) typed else {
            val authority = typed.substringBefore('/')
            val host = authority.substringBeforeLast(':', authority)
            val plain = authority.contains(':') || IPV4.matches(host) || host == "localhost"
            (if (plain) "http://" else "https://") + typed
        }
        val uri = runCatching { URI(withScheme) }.getOrNull()
            ?: return Result.failure(IllegalArgumentException("That is not an address"))
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https")
            return Result.failure(IllegalArgumentException("The address must start with http:// or https://"))
        val host = uri.host
        if (host.isNullOrEmpty()) return Result.failure(IllegalArgumentException("That address has no host name"))
        if (uri.userInfo != null) return Result.failure(IllegalArgumentException("Leave user names and passwords out of the address"))
        if (uri.rawQuery != null || uri.rawFragment != null)
            return Result.failure(IllegalArgumentException("Leave out everything after ? or #"))
        val port = if (uri.port == -1) "" else ":${uri.port}"
        val path = (uri.rawPath ?: "").trimEnd('/')
        return Result.success("$scheme://${host.lowercase()}$port$path")
    }

    /**
     * The only two places the widget, the tile and a notification ever open:
     * the list, and one agent's conversation. No query and no fragment, so
     * nothing that arrives in an intent can pre-fill or trigger anything on
     * the page it lands on.
     */
    private val OPENABLE = Regex("""^/(a/[A-Za-z0-9%._~:-]+)?$""")

    /**
     * The full address of a page inside the instance.
     *
     * [path] arrives in an intent. Anything that is not exactly one of the
     * two shapes above opens the list instead, so an intent can neither point
     * the app's browser at another site nor steer it to an arbitrary page of
     * this one.
     */
    fun resolve(instance: String, path: String?): String =
        instance + (path?.takeIf(OPENABLE::matches) ?: "/")

    /** Is [url] a page of the instance, rather than somewhere a link led away to? */
    fun sameOrigin(instance: String, url: String): Boolean {
        val home = runCatching { URI(instance) }.getOrNull() ?: return false
        val there = runCatching { URI(url) }.getOrNull() ?: return false
        return home.scheme.equals(there.scheme, ignoreCase = true) &&
            home.host != null && home.host.equals(there.host, ignoreCase = true) &&
            effectivePort(home) == effectivePort(there)
    }

    private fun effectivePort(uri: URI): Int = when {
        uri.port != -1 -> uri.port
        uri.scheme.equals("https", ignoreCase = true) -> 443
        else -> 80
    }
}
