package main

import (
	"fmt"
	"os"

	"github.com/joho/godotenv"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/database"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
)

func main() {
	// Initialize logging
	logging.InitFromEnv()
	logger := logging.GetDefaultLogger()

	// Load environment variables
	if err := godotenv.Load(); err != nil {
		logger.Info("No .env file found, using system environment variables")
	}

	logger.Info("Starting database seed process...")

	// Initialize database
	db, err := database.Initialize()
	if err != nil {
		logger.Fatal("Failed to initialize database", err)
	}

	// Get underlying SQL database for proper connection management
	sqlDB, err := db.DB()
	if err != nil {
		logger.Fatal("Failed to get database instance", err)
	}
	defer func() {
		if err := sqlDB.Close(); err != nil {
			logger.Error("Error closing database", err)
		}
	}()

	// Run migrations first to ensure all tables exist
	if err := database.RunMigrations(db); err != nil {
		logger.Fatal("Failed to run migrations", err)
	}

	// Check if force flag is provided
	force := false
	if len(os.Args) > 1 && os.Args[1] == "--force" {
		force = true
		logger.Info("Force flag detected - will seed data even if users exist")
	}

	// Seed data
	passwords, err := database.SeedData(db, force)
	if err != nil {
		logger.Fatal("Failed to seed database", err)
	}
	if passwords == nil {
		fmt.Println("\nThe database already has users, so no demo accounts were created (use --force to start over).")
		return
	}

	fmt.Println("\n✅ Database seeding completed successfully!")
	// Output demo credentials
	fmt.Println("\n=================================")
	fmt.Println("Database seeded successfully!")
	fmt.Println("=================================")
	fmt.Println("\nDemo Accounts:")
	fmt.Printf("  Site Admin (password: %s): admin\n", passwords.Admin)
	fmt.Printf("  Group Admin (password: %s): mjaeger  (Merry Jaeger)\n", passwords.Admin)
	fmt.Printf("  Group Admin (password: %s): snijem   (Sophia Nijem)\n", passwords.Admin)
	fmt.Printf("  Volunteer (password: %s): twallace (Terry Wallace)\n", passwords.Volunteer)
	fmt.Printf("  Volunteer (password: %s): alex     (Alex Rivera)\n", passwords.Volunteer)
	fmt.Printf("  Volunteer (password: %s): jordan   (Jordan Chen)\n", passwords.Volunteer)
	fmt.Printf("  Volunteer (password: %s): casey    (Casey Morgan)\n", passwords.Volunteer)
	fmt.Printf("  Volunteer (password: %s): taylor   (Taylor Brooks)\n", passwords.Volunteer)
	fmt.Println("\nAll users have access to the ModSquad group.")
	fmt.Println("mjaeger and snijem are group admins for ModSquad.")
	fmt.Println("ModSquad has 10 dogs with Unsplash images!")
	fmt.Println("Email notifications are disabled by default (opt-in).")
	fmt.Println("=================================")
}
