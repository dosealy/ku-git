package gitcli

import "testing"

func TestValidateRemoteURL(t *testing.T) {
	ok := []string{
		"https://github.com/u/r.git",
		"http://localhost:3000/r",
		"ssh://git@host.example/r.git",
		"git://host/r",
		"git@github.com:u/r.git",
		"/srv/git/r.git",
		`C:\repos\r`,
		"C:/repos/r",
		`\\fileserver\share\r`,
		"relative/path/r",
	}
	for _, u := range ok {
		if err := validateRemoteURL(u); err != nil {
			t.Errorf("validateRemoteURL(%q) = %v, want nil", u, err)
		}
	}

	bad := []string{
		"",
		"-oProxyCommand=evil",
		"ext::sh -c \"touch /tmp/pwned\"",
		"fd::17/foo",
		"ssh://\nhost/r",
		"transport::whatever",
	}
	for _, u := range bad {
		if err := validateRemoteURL(u); err == nil {
			t.Errorf("validateRemoteURL(%q) = nil, want error", u)
		}
	}
}

func TestValidateRefArg(t *testing.T) {
	if err := validateRefArg("分支", "main"); err != nil {
		t.Errorf("plain ref rejected: %v", err)
	}
	if err := validateRefArg("分支", "feature/x-y"); err != nil {
		t.Errorf("slashed ref rejected: %v", err)
	}
	for _, bad := range []string{"", "--exec=calc", "-x", "a\nb", "a\x00b"} {
		if err := validateRefArg("分支", bad); err == nil {
			t.Errorf("validateRefArg(%q) = nil, want error", bad)
		}
	}
	if err := validateOptionalRefArg("起点", ""); err != nil {
		t.Errorf("optional empty ref should be allowed: %v", err)
	}
}
