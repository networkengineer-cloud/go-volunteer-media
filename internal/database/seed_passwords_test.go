package database

import "testing"

func TestNewDemoPasswords(t *testing.T) {
	const remote = "psql-example.postgres.database.azure.com"
	t.Setenv("SEED_PASSWORD", "")
	for _, host := range []string{"", "localhost", "127.0.0.1", "::1", "postgres_dev", "/var/run/postgresql"} {
		if got, err := newDemoPasswords(host); err != nil || *got != localDemoPasswords {
			t.Errorf("%q: got other passwords than the local ones (%v)", host, err)
		}
	}

	seen := map[string]bool{localDemoPasswords.Admin: true, localDemoPasswords.Volunteer: true}
	for _, host := range []string{remote, remote, "10.0.0.5", "2001:db8::1"} {
		got, err := newDemoPasswords(host)
		if err != nil {
			t.Fatal(err)
		}
		if seen[got.Admin] || got.Volunteer != got.Admin || len(got.Admin) < 20 {
			t.Errorf("%q: %+v is not a new random password", host, got)
		}
		seen[got.Admin] = true
	}

	t.Setenv("SEED_PASSWORD", "a chosen password")
	for _, host := range []string{"localhost", remote} {
		if got, err := newDemoPasswords(host); err != nil || got.Admin != "a chosen password" || got.Volunteer != got.Admin {
			t.Errorf("%q: got %+v (%v), want SEED_PASSWORD", host, got, err)
		}
	}
	t.Setenv("SEED_PASSWORD", "short")
	if _, err := newDemoPasswords(remote); err == nil {
		t.Error("a short SEED_PASSWORD was accepted")
	}
}
