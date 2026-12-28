package main

import "testing"

func TestCheckTargetOnlyAllowsTheScratchDatabase(t *testing.T) {
	if err := checkTarget("localhost", "sanitize_scratch"); err != nil {
		t.Errorf("the scratch database must be allowed: %v", err)
	}
	for _, target := range [][2]string{
		{"localhost", "volunteer_media_dev"},
		{"psql-volunteer-media-dev.postgres.database.azure.com", "sanitize_scratch"},
		{"psql-volunteer-media-prod.postgres.database.azure.com", "volunteermedia"},
		{"postgres_dev", "sanitize_scratch"},
		{"", "sanitize_scratch"},
	} {
		if checkTarget(target[0], target[1]) == nil {
			t.Errorf("must refuse %q on %q", target[1], target[0])
		}
	}
}
