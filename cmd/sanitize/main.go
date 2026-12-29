// Command sanitize turns a restored copy of the production database into one
// that is safe to test with. scripts/db-copy.sh runs it on a throwaway
// database; it refuses any other.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/sanitize"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const scratchDatabase = "sanitize_scratch"

func main() {
	filesPath := flag.String("files", "", "where to write the list of files the copy refers to")
	samplesDir := flag.String("samples", "", "folder to write the sample documents to")
	flag.Parse()
	if err := run(*filesPath, *samplesDir); err != nil {
		fmt.Fprintln(os.Stderr, "sanitize:", err)
		os.Exit(1)
	}
}

// checkTarget refuses every database but the throwaway one on this machine:
// what it sanitizes is gone.
func checkTarget(host, name string) error {
	if host != "localhost" || name != scratchDatabase {
		return fmt.Errorf("refusing to run on database %q on %q: only on %s on localhost", name, host, scratchDatabase)
	}
	return nil
}

func run(filesPath, samplesDir string) error {
	if filesPath == "" || samplesDir == "" {
		return fmt.Errorf("both --files and --samples are needed")
	}
	host, name := os.Getenv("DB_HOST"), os.Getenv("DB_NAME")
	if err := checkTarget(host, name); err != nil {
		return err
	}
	dsn := fmt.Sprintf("host=%s port=%s user=%s password=%s dbname=%s sslmode=disable connect_timeout=10",
		host, os.Getenv("DB_PORT"), os.Getenv("DB_USER"), os.Getenv("DB_PASSWORD"), name)
	// GORM's logger would print the statements, and with them what is in the rows.
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{Logger: logger.Discard})
	if err != nil {
		return fmt.Errorf("failed to connect: %w", err)
	}
	files, err := sanitize.Run(context.Background(), db, sanitize.Options{TestPassword: os.Getenv("SANITIZE_TEST_PASSWORD")})
	if err != nil {
		return err
	}

	list, err := json.MarshalIndent(files, "", "  ")
	if err != nil {
		return err
	}
	for path, data := range map[string][]byte{
		filesPath:                                list,
		filepath.Join(samplesDir, "sample.pdf"):  sanitize.SamplePDF,
		filepath.Join(samplesDir, "sample.docx"): sanitize.SampleDOCX,
	} {
		if err := os.WriteFile(path, data, 0o600); err != nil {
			return err
		}
	}
	fmt.Printf("Sanitized. The copy refers to %d photos and videos and %d documents.\n", len(files.Media), len(files.Documents))
	return nil
}
