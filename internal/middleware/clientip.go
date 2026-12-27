package middleware

import (
	"net/netip"
	"os"
	"strings"

	"github.com/gin-gonic/gin"
)

// privateProxyRanges are the addresses the hosting platform's own ingress
// connects from: loopback, private networks and the shared address space
// (100.64.0.0/10) Azure Container Apps uses internally. None is reachable from
// the internet.
var privateProxyRanges = []string{
	"127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10",
	"::1/128", "fc00::/7", "fe80::/10",
}

// ConfigureTrustedProxies tells router whose X-Forwarded-For entries to
// believe, so that c.ClientIP() is the address that reached the outermost proxy
// we know. Gin's default believes everyone, which lets a client pick its own
// address, and with it its own rate limits.
//
// Each proxy appends the address it was called from. Reading from the right,
// the first address that isn't a trusted proxy is the client; anything to its
// left was sent by the client and is ignored.
//
// The default list is the platform's ingress plus Cloudflare. TRUSTED_PROXIES
// (comma-separated CIDRs) replaces it.
func ConfigureTrustedProxies(router *gin.Engine) error {
	proxies := append(append(append([]string{}, privateProxyRanges...), cloudflareIPv4Ranges...), cloudflareIPv6Ranges...)
	if v := strings.TrimSpace(os.Getenv("TRUSTED_PROXIES")); v != "" {
		proxies = nil
		for _, cidr := range strings.Split(v, ",") {
			if cidr = strings.TrimSpace(cidr); cidr != "" {
				proxies = append(proxies, cidr)
			}
		}
	}
	// Not X-Real-IP, which Gin also reads by default: our proxies don't set it,
	// so it only ever comes from the client.
	router.RemoteIPHeaders = []string{"X-Forwarded-For"}
	return router.SetTrustedProxies(proxies)
}

// ClientSource is the caller's address for counting attempts against. An IPv6
// customer gets at least a /64, so all of one counts as a single source.
func ClientSource(c *gin.Context) string {
	ip := c.ClientIP()
	addr, err := netip.ParseAddr(ip)
	if err != nil {
		return ip
	}
	addr = addr.Unmap()
	if addr.Is4() {
		return addr.String()
	}
	prefix, err := addr.WithZone("").Prefix(64)
	if err != nil {
		return ip
	}
	return prefix.String()
}
