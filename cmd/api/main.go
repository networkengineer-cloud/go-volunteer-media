package main

import (
	"context"
	"io/fs"
	"net/http"
	"os"
	"os/signal"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gin-gonic/gin/binding"

	"github.com/go-playground/validator/v10"

	"github.com/gin-gonic/gin"
	"github.com/joho/godotenv"
	"github.com/networkengineer-cloud/go-volunteer-media/frontend"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/convert"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/database"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/featureflag"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/groupme"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/handlers"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/lifecycle"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/mcpserver"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/ratelimit"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/storage"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/telemetry"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/version"
	"go.opentelemetry.io/contrib/instrumentation/github.com/gin-gonic/gin/otelgin"
	"gorm.io/gorm"
)

// startupMetricsFlushTimeout bounds the background export newEmailService
// starts, retries included.
const startupMetricsFlushTimeout = 30 * time.Second

// newEmailService builds the email service and, in the background so startup
// never waits on the network, exports the zero-valued recipient counters it
// just created. Otherwise they'd sit in memory until the first periodic
// export, up to 60s later: a send that fails before then would make the
// series' first exported value non-zero, which increase() can't see.
func newEmailService(db *gorm.DB) *email.Service {
	svc := email.NewService(db)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), startupMetricsFlushTimeout)
		defer cancel()
		if err := telemetry.FlushMetrics(ctx); err != nil {
			logging.WithField("error", err.Error()).Warn("failed to export startup metrics; the next periodic export will retry")
		}
	}()
	return svc
}

func main() {
	// time.Local is forced to UTC in internal/database's init() (imported
	// below via internal/database) - see that file for why.

	// Load environment variables first so everything below — logging,
	// telemetry, database config — observes vars set only in .env, not just
	// the process environment. The "no .env file" notice itself is logged
	// further down, after InitFromEnv, so it respects the operator's
	// configured LOG_LEVEL/LOG_FORMAT instead of the package's pre-init
	// defaults.
	dotenvErr := godotenv.Load()

	// Initialize logging from environment variables
	logging.InitFromEnv()
	logger := logging.GetDefaultLogger()

	if dotenvErr != nil {
		logger.Info("No .env file found, using system environment variables")
	}

	// serviceName identifies this process in traces/metrics/logs. Defaults to
	// "go-volunteer-media" but is operator-overridable via OTEL_SERVICE_NAME,
	// matching the knob documented in .env.example/DEPLOYMENT.md/Terraform.
	serviceName := os.Getenv("OTEL_SERVICE_NAME")
	if serviceName == "" {
		serviceName = "go-volunteer-media"
	}

	// Initialize OpenTelemetry (traces, metrics, logs). No-op if
	// OTEL_EXPORTER_OTLP_ENDPOINT is unset — never blocks startup. No timeout
	// here: exporter/resource construction is local setup only (env var
	// reads, no network dial), so there's nothing for a deadline to bound —
	// actual export happens later, asynchronously, in background batch
	// processors.
	telemetry.Init(context.Background(), serviceName, os.Getenv("ENV"), version.GitSHA)

	shutdownTelemetry := func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := telemetry.Shutdown(shutdownCtx); err != nil {
			logger.Error("Error shutting down telemetry", err)
		}
	}
	defer shutdownTelemetry()
	// logger.Fatal exits via os.Exit, which skips deferred functions, so the
	// deferred shutdownTelemetry above never runs on a fatal startup/runtime
	// error. Registering it as a shutdown hook ensures the crash itself (and
	// any spans/metrics buffered up to that point) still gets flushed.
	lifecycle.SetShutdownHook(shutdownTelemetry)

	// Register custom validators and use JSON tag names in validation error messages
	v, ok := binding.Validator.Engine().(*validator.Validate)
	if ok {
		_ = v.RegisterValidation("usernamechars", func(fl validator.FieldLevel) bool {
			username := fl.Field().String()
			// Allow letters, numbers, underscore, dot, and dash
			matched, _ := regexp.MatchString(`^[a-zA-Z0-9_.-]+$`, username)
			return matched
		})
		// Use the json tag name so validation errors report field names as they appear in the API
		v.RegisterTagNameFunc(func(fld reflect.StructField) string {
			name := strings.SplitN(fld.Tag.Get("json"), ",", 2)[0]
			if name == "-" {
				return ""
			}
			return name
		})
	}

	// Without a usable secret nobody can sign in. Say so now, not at the first
	// request that needs it, which used to take the running server down.
	if err := auth.CheckJWTSecret(); err != nil {
		logger.Fatal("Invalid JWT_SECRET", err)
	}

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
		logger.Info("Database connection closed")
	}()

	// Run migrations
	if err := database.Migrate(); err != nil {
		logger.Fatal("Failed to run migrations", err)
	}

	// Initialize storage provider
	storageConfig := storage.LoadConfig()
	storageProvider, err := storage.NewProvider(storageConfig, db)
	if err != nil {
		logger.Fatal("Failed to initialize storage provider", err)
	}
	logger.WithFields(map[string]interface{}{
		"provider": storageConfig.Provider,
	}).Info("Storage provider initialized")

	// Initialize document converter (LibreOffice must be installed in the container).
	converter := convert.NewLibreOfficeConverter()

	// Initialize email service
	emailService := newEmailService(db)
	if emailService.IsConfigured() {
		logger.Info("Email service configured and ready")
	} else {
		logger.Info("Email service not configured - password reset and email notifications will be disabled")
	}

	// Initialize embedding provider for semantic search. Declared as the
	// interface type (not *embedding.VoyageEmbedder) so it can be reset to a
	// true nil interface below — embedding.Usable(nil) then correctly
	// disables every one of its five call sites (the three write-path embed
	// helpers, the reconciliation sweep, and the search handler) instead of
	// each one independently discovering a broken schema at query time.
	var embedder embedding.Embedder = embedding.NewVoyageEmbedder()
	if embedder.IsConfigured() {
		logger.Info("Voyage embedding provider configured and ready")
		if !database.VectorSchemaReady(db) {
			logger.Error("Vector schema not ready (pgvector extension or embedding columns missing) - disabling semantic search; falling back to keyword-only search", nil)
			embedder = nil
		}
	} else {
		logger.Info("Voyage embedding provider not configured - search will be keyword-only")
	}

	// Reconciliation sweep: backfills missing embeddings and retries failed
	// write-path embed attempts. A no-op while SEMANTIC_SEARCH_ENABLED is
	// false or the embedder isn't configured (sweepAnimals/sweepComments
	// find nothing new to do, and StartReconciliationSweep itself checks the
	// flag every tick before doing any work).
	stopEmbeddingSweep := embedding.StartReconciliationSweep(db, embedder, 60*time.Second)

	// Initialize GroupMe service
	groupMeService := groupme.NewService()
	logger.Info("GroupMe service initialized and ready")

	// Coverage digest sweep: announces coverage requests once they've sat
	// unannounced for the quiet period, so a volunteer flagging several
	// shifts produces one email and one GroupMe post rather than one per
	// shift. Must start after groupMeService above, which it notifies
	// through. Safe with multiple replicas — each digest is claimed in the
	// database before it is sent.
	stopCoverageDigestSweep := handlers.StartCoverageDigestSweep(db, emailService, groupMeService, 60*time.Second)

	// Weekly coverage reminder (WEEKLY_COVERAGE_REMINDER_ENABLED): Sunday afternoon (shelter time, see
	// the shelter_timezone site setting and WEEKLY_COVERAGE_REMINDER_HOUR), each scheduling group
	// is emailed the coverage requests still open for the coming week. Safe
	// with multiple replicas — each group's send is claimed in the database.
	stopWeeklyCoverageReminder := handlers.StartWeeklyCoverageReminder(db, emailService, 5*time.Minute)

	// Pending schedule sweep: applies future-dated schedule changes once
	// their effective date arrives. Safe with multiple replicas — each change
	// is deleted inside the same transaction that applies it.
	stopPendingScheduleSweep := handlers.StartPendingScheduleSweep(db, time.Hour)

	// Shared auth rate limiter; its sweep deletes expired counters, those of
	// the coverage reopen limits included, which count per day. Safe
	// with multiple replicas - the delete is idempotent.
	authRateLimiter := ratelimit.New(db)
	stopRateLimitSweep := authRateLimiter.StartSweep(10*time.Minute, 24*time.Hour)

	// LaunchDarkly, for features rolled out to particular users. Connects in
	// the background; without LAUNCHDARKLY_SDK_KEY every such feature is off.
	flags := featureflag.NewFromEnv()
	defer flags.Close()

	// Load embedded frontend assets at startup
	distFS, err := fs.Sub(frontend.DistFS, "dist")
	if err != nil {
		logger.Fatal("Failed to create dist sub-filesystem", err)
	}
	indexBytes, err := fs.ReadFile(distFS, "index.html")
	if err != nil {
		logger.Fatal("Failed to read embedded index.html", err)
	}
	assetsSubFS, err := fs.Sub(frontend.DistFS, "dist/assets")
	if err != nil {
		logger.Fatal("Failed to create assets sub-filesystem", err)
	}

	// Set up Gin router
	// Disable Gin's default logger since we're using our own
	gin.SetMode(gin.ReleaseMode)
	router := gin.New()
	if err := middleware.ConfigureTrustedProxies(router); err != nil {
		logger.Fatal("Invalid TRUSTED_PROXIES", err)
	}

	registerCoreMiddleware(router, serviceName)

	// Security headers middleware (add before CORS)
	router.Use(middleware.SecurityHeaders())

	// Request ID middleware for tracing
	router.Use(middleware.RequestID())

	// Structured logging middleware
	router.Use(middleware.LoggingMiddleware())

	// Request-scoped DB middleware — binds *gorm.DB to the request context
	// once per request so GORM's OTel plugin nests query spans under the
	// request's trace. Handlers retrieve it via middleware.GetDB(c).
	router.Use(middleware.DBMiddleware(db))

	// Max request body size middleware — 10 MB default for most routes.
	// Document upload routes raise this to 25 MB via per-route middleware.
	// Per-type limits are enforced by ValidateImageUpload / ValidateDocumentUpload.
	router.Use(middleware.MaxRequestBodySize(10 * 1024 * 1024))

	// CORS middleware
	router.Use(middleware.CORS())

	// Health check endpoints (public, no auth required)
	registerHealthRoutes(router, db)

	// Serve uploaded images from database (public, cached)
	// Legacy: also serve from filesystem for backwards compatibility
	router.Static("/uploads", "./public/uploads")
	router.StaticFile("/default-hero.svg", "./public/default-hero.svg")

	// Serve security.txt for responsible vulnerability disclosure
	router.StaticFile("/.well-known/security.txt", "./public/.well-known/security.txt")

	// API routes
	api := router.Group("/api")

	// Serve images from database (public endpoint, no auth required)
	api.GET("/images/:uuid", handlers.ServeImage(db, storageProvider))
	// Serve video blobs through the backend proxy (public, no auth required)
	api.GET("/videos/:uuid", handlers.ServeVideo(db, storageProvider))

	// Public routes (with rate limiting for auth endpoints). Counters are
	// shared across replicas (internal/ratelimit). Login is limited per
	// account + IP, so volunteers sharing the shelter's public IP don't
	// throttle each other, with a looser per-IP ceiling on top. The account
	// recovery routes share one tight per-IP limit (see ratelimit.AuthLimits).
	authChecks := ratelimit.NewAuthChecks(ratelimit.AuthLimits{
		PerAccountPerMinute:    envPositiveInt("AUTH_RATE_LIMIT_PER_MINUTE", ratelimit.DefaultAuthLimits.PerAccountPerMinute),
		LoginPerIPPerMinute:    envPositiveInt("AUTH_IP_RATE_LIMIT_PER_MINUTE", ratelimit.DefaultAuthLimits.LoginPerIPPerMinute),
		RecoveryPerIPPerMinute: envPositiveInt("AUTH_RECOVERY_IP_RATE_LIMIT_PER_MINUTE", ratelimit.DefaultAuthLimits.RecoveryPerIPPerMinute),
		RecoveryPerIPPerHour:   envPositiveInt("AUTH_RECOVERY_IP_RATE_LIMIT_PER_HOUR", ratelimit.DefaultAuthLimits.RecoveryPerIPPerHour),
	})
	api.POST("/login", middleware.SmallBody(), ratelimit.Middleware(authRateLimiter, authChecks.Login...), handlers.Login(db))
	// Registration disabled - invite-only system. Admins can create users via /api/admin/users
	api.POST("/request-password-reset", middleware.SmallBody(), ratelimit.Middleware(authRateLimiter, authChecks.RequestPasswordReset...), handlers.RequestPasswordReset(db, emailService))
	api.POST("/reset-password", middleware.SmallBody(), ratelimit.Middleware(authRateLimiter, authChecks.ResetPassword...), handlers.ResetPassword(db))
	api.POST("/setup-password", middleware.SmallBody(), ratelimit.Middleware(authRateLimiter, authChecks.SetupPassword...), handlers.SetupPassword(db)) // New user password setup (invite flow)

	// Site settings (public read)
	api.GET("/settings", handlers.GetSiteSettings(db))

	// Protected routes
	protected := api.Group("/")
	protected.Use(middleware.AuthRequired(db))
	{
		// Environment info (authenticated users can check environment)
		protected.GET("/environment", handlers.GetEnvironment())

		// User routes
		protected.GET("/me", handlers.GetCurrentUser(db, flags))
		protected.GET("/users/:id/profile", handlers.GetUserProfile(db))
		protected.PUT("/me/profile", handlers.UpdateCurrentUserProfile(db))
		protected.GET("/email-preferences", handlers.GetEmailPreferences(db))
		protected.PUT("/email-preferences", handlers.UpdateEmailPreferences(db))
		protected.PUT("/default-group", handlers.SetDefaultGroup(db))
		protected.GET("/default-group", handlers.GetDefaultGroup(db))

		// Announcement routes (all authenticated users can view)
		protected.GET("/announcements", handlers.GetAnnouncements(db))

		// Group routes
		protected.GET("/groups", handlers.GetGroups(db))

		// Image upload (authenticated users only) - stores in database
		protected.POST("/animals/upload-image", handlers.UploadAnimalImageSimple(db, storageProvider))

		// Document serving route (PROTECTED): requires authentication and group membership
		protected.GET("/documents/:uuid", handlers.ServeAnimalProtocolDocument(db, storageProvider))

		// Statistics routes (accessible by authenticated users, filtered by permissions)
		protected.GET("/statistics/comment-tags", handlers.GetCommentTagStatistics(db))

		// Group admin management (accessible by site admins and group admins)
		// Authorization is checked within the handlers
		protected.POST("/groups/:id/admins/:userId", handlers.PromoteGroupAdmin(db))
		protected.DELETE("/groups/:id/admins/:userId", handlers.DemoteGroupAdmin(db))

		// User management (accessible by site admins and group admins for users in their groups)
		// Authorization is checked within the handlers
		protected.POST("/users", handlers.GroupAdminCreateUser(db, emailService))
		protected.PUT("/users/:userId", handlers.GroupAdminUpdateUser(db))    // Handles both site admins and group admins
		protected.DELETE("/users/:userId", handlers.GroupAdminDeleteUser(db)) // Handles both site admins and group admins
		protected.POST("/users/:userId/reset-password", handlers.AdminResetUserPassword(db))
		protected.POST("/users/:userId/resend-invitation", handlers.ResendInvitation(db, emailService))
		protected.POST("/users/:userId/unlock", handlers.UnlockUserAccount(db)) // Site admins and group admins

		// Admin only routes
		admin := protected.Group("/admin")
		admin.Use(middleware.AdminRequired())
		{
			admin.GET("/users", handlers.GetAllUsers(db))
			admin.POST("/users", handlers.AdminCreateUser(db, emailService))
			admin.PUT("/users/:userId", handlers.AdminUpdateUser(db)) // Admin-specific endpoint (preferred path for admins)
			admin.DELETE("/users/:userId", handlers.AdminDeleteUser(db))
			admin.GET("/users/deleted", handlers.GetDeletedUsers(db))
			admin.POST("/users/:userId/restore", handlers.RestoreUser(db))
			admin.POST("/users/:userId/promote", handlers.PromoteUser(db))
			admin.POST("/users/:userId/demote", handlers.DemoteUser(db))

			// Group management (admin only)
			admin.POST("/groups", handlers.CreateGroup(db))
			admin.PUT("/groups/:id", handlers.UpdateGroup(db))
			admin.DELETE("/groups/:id", handlers.DeleteGroup(db))
			admin.POST("/groups/upload-image", handlers.UploadGroupImage(db, storageProvider))
			admin.POST("/users/:userId/groups/:groupId", handlers.AddUserToGroup(db))
			admin.DELETE("/users/:userId/groups/:groupId", handlers.RemoveUserFromGroup(db))

			// Announcement routes (admin only)
			admin.POST("/announcements", handlers.CreateAnnouncement(db, emailService, groupMeService))
			admin.DELETE("/announcements/:id", handlers.DeleteAnnouncement(db))

			// Site settings management (admin only)
			admin.PUT("/settings/:key", handlers.UpdateSiteSetting(db))
			admin.POST("/settings/upload-hero-image", handlers.UploadHeroImage(db, storageProvider))

			// Bulk animal management (admin only)
			admin.GET("/animals", handlers.GetAllAnimals(db))
			admin.POST("/animals/bulk-update", handlers.BulkUpdateAnimals(db))
			admin.POST("/animals/import-csv", handlers.ImportAnimalsCSV(db, embedder))
			admin.GET("/animals/export-csv", handlers.ExportAnimalsCSV(db))
			admin.GET("/animals/export-comments-csv", handlers.ExportAnimalCommentsCSV(db))
			admin.PUT("/animals/:animalId", handlers.UpdateAnimalAdmin(db, emailService, embedder))

			// Animal image management (admin only)
			admin.PUT("/animals/:animalId/images/:imageId/set-profile", handlers.SetAnimalProfilePicture(db))

			// Database seeding (admin only, dangerous operation)
			admin.POST("/seed-database", handlers.SeedDatabase(db))

			// Statistics routes (admin only)
			admin.GET("/statistics/groups", handlers.GetGroupStatistics(db))
			admin.GET("/statistics/users", handlers.GetUserStatistics(db))

			// Admin dashboard
			admin.GET("/dashboard/stats", handlers.GetAdminDashboardStats(db))

			// Admin content moderation - view deleted content
			admin.GET("/groups/:id/deleted-comments", handlers.GetDeletedComments(db))
			admin.GET("/groups/:id/deleted-images", handlers.GetDeletedImages(db))

			// API tokens (admin only, self-service — each admin manages only their own)
			admin.GET("/api-tokens", handlers.ListMyAPITokens(db))
			admin.POST("/api-tokens", handlers.CreateAPIToken(db))
			admin.DELETE("/api-tokens/:tokenId", handlers.RevokeAPIToken(db))
		}

		// Group-specific routes
		group := protected.Group("/groups/:id")
		{
			group.GET("", handlers.GetGroup(db))
			group.GET("/membership", handlers.GetGroupMembership(db))

			// Animal routes - viewing accessible to all group members
			group.GET("/animals", handlers.GetAnimals(db))
			group.GET("/animals/:animalId", handlers.GetAnimal(db))
			group.GET("/animals/check-duplicates", handlers.CheckDuplicateNames(db))
			group.GET("/animals/numbers", handlers.GetAnimalNumbers(db))

			// Hybrid search over animals, comments, and updates: Postgres
			// full-text keyword ranking, fused via RRF with semantic
			// (embedding) ranking when SEMANTIC_SEARCH_ENABLED and Voyage
			// are both configured — see handlers.Search's doc comment.
			group.GET("/search", handlers.Search(db, embedder))

			// Animal images - all group members can view, upload, and set profile pictures
			group.GET("/animals/:animalId/images", handlers.GetAnimalImages(db))
			group.POST("/animals/:animalId/images", handlers.UploadAnimalImageToGallery(db, storageProvider))
			group.DELETE("/animals/:animalId/images/:imageId", handlers.DeleteAnimalImage(db, storageProvider))
			// Profile picture selection - available to all group members to help curate animal photos
			group.PUT("/animals/:animalId/images/:imageId/set-profile", handlers.SetAnimalProfilePictureGroupScoped(db))

			// Animal media and videos - all group members can view, upload videos, and delete videos
			group.GET("/animals/:animalId/media", handlers.GetAnimalMedia(db))
			group.POST("/animals/:animalId/videos",
				middleware.MaxRequestBodySize(210*1024*1024),
				handlers.UploadAnimalVideo(db, storageProvider))
			group.DELETE("/animals/:animalId/videos/:videoId", handlers.DeleteAnimalVideo(db, storageProvider))

			// Animal comments - all group members can view, add, and edit own comments
			group.GET("/animals/:animalId/comments", handlers.GetAnimalComments(db))
			group.POST("/animals/:animalId/comments", handlers.CreateAnimalComment(db, embedder))
			group.PUT("/animals/:animalId/comments/:commentId", handlers.UpdateAnimalComment(db, embedder))
			group.DELETE("/animals/:animalId/comments/:commentId", handlers.DeleteAnimalComment(db))
			group.GET("/animals/:animalId/comments/:commentId/history", handlers.GetCommentHistory(db))
			group.GET("/animals/:animalId/comments/:commentId/position", handlers.GetAnimalCommentPosition(db))

			// Latest comments across the group
			group.GET("/latest-comments", handlers.GetGroupLatestComments(db))

			// Activity feed - unified view of announcements and comments
			group.GET("/activity-feed", handlers.GetGroupActivityFeed(db))

			// Updates routes
			group.GET("/updates", handlers.GetUpdates(db))
			group.GET("/updates/:updateId", handlers.GetUpdate(db))
			group.POST("/updates", handlers.CreateUpdate(db, emailService, groupMeService, embedder))
			group.DELETE("/updates/:updateId", handlers.DeleteUpdate(db))

			// Protocol/Script routes - all group members can view
			group.GET("/protocols", handlers.GetProtocols(db))
			group.GET("/protocols/:protocolId", handlers.GetProtocol(db))
			group.GET("/scripts", handlers.GetScripts(db))
			group.GET("/scripts/:scriptId", handlers.GetScript(db))
			group.GET("/documents", handlers.GetGroupDocuments(db))

			// Group-specific tag routes - viewing accessible to all group members
			// Tag management (create/update/delete) requires group admin or site admin
			group.GET("/animal-tags", handlers.GetAnimalTags(db))
			group.POST("/animal-tags", handlers.CreateAnimalTag(db))
			group.PUT("/animal-tags/:tagId", handlers.UpdateAnimalTag(db))
			group.DELETE("/animal-tags/:tagId", handlers.DeleteAnimalTag(db))

			group.GET("/comment-tags", handlers.GetCommentTags(db))
			group.POST("/comment-tags", handlers.CreateCommentTag(db))
			group.DELETE("/comment-tags/:tagId", handlers.DeleteCommentTag(db))

			// User skill-level tag routes - viewing accessible to all group members
			// Tag management requires group admin or site admin
			group.GET("/user-skill-tags", handlers.GetUserSkillTags(db))
			group.POST("/user-skill-tags", handlers.CreateUserSkillTag(db))
			group.PUT("/user-skill-tags/:tagId", handlers.UpdateUserSkillTag(db))
			group.DELETE("/user-skill-tags/:tagId", handlers.DeleteUserSkillTag(db))
			group.PUT("/members/:userId/skill-tags", handlers.AssignUserSkillTags(db))

			// Group settings - group admin or site admin can update
			group.PUT("/settings", handlers.UpdateGroupSettings(db))

			// Member management - group admin or site admin (checks access within handlers)
			group.GET("/members", handlers.GetGroupMembers(db))
			group.POST("/members/:userId", handlers.AddMemberToGroup(db))
			group.DELETE("/members/:userId", handlers.RemoveMemberFromGroup(db))
			group.POST("/members/:userId/promote", handlers.PromoteMemberToGroupAdmin(db))
			group.POST("/members/:userId/demote", handlers.DemoteMemberFromGroupAdmin(db))

			group.PATCH("/scheduling", handlers.UpdateGroupScheduling(db))
			group.PATCH("/weekly-coverage-reminder", handlers.UpdateGroupWeeklyCoverageReminder(db))
			group.GET("/schedule/me", handlers.GetMySchedule(db))
			group.PUT("/schedule/me", handlers.UpdateMySchedule(db))
			group.GET("/schedule/me/upcoming", handlers.GetMyUpcomingShifts(db))
			group.GET("/schedule/me/pending", handlers.ListMyPendingScheduleChanges(db))
			group.DELETE("/schedule/me/pending/:changeId", handlers.CancelMyPendingScheduleChange(db))
			group.GET("/schedule/overview", handlers.GetGroupScheduleOverview(db))
			group.GET("/schedule/coverage-requests", handlers.ListCoverageRequests(db))
			group.POST("/schedule/coverage-requests", handlers.CreateCoverageRequest(db))
			group.POST("/schedule/coverage-requests/batch", handlers.CreateCoverageRequestsBatch(db))
			group.POST("/schedule/coverage-requests/cancel-batch", handlers.CancelCoverageRequestsBatch(db))
			group.POST("/schedule/coverage-requests/claim-batch", handlers.ClaimCoverageRequestsBatch(db, emailService, groupMeService))
			group.POST("/schedule/coverage-requests/remind", handlers.SendCoverageReminder(db, emailService, groupMeService))
			group.POST("/schedule/coverage-requests/:requestId/claim", handlers.ClaimCoverageRequest(db, emailService, groupMeService))
			group.POST("/schedule/coverage-requests/:requestId/reopen", handlers.ReopenCoverageRequest(db, emailService, groupMeService))
			group.POST("/schedule/reassign", handlers.ReassignShiftsBatch(db, emailService, groupMeService))
			group.PATCH("/schedule/coverage-requests/:requestId/priority", handlers.UpdateCoverageRequestPriority(db))
			group.DELETE("/schedule/coverage-requests/:requestId", handlers.CancelCoverageRequest(db))
			group.GET("/schedule/:userId", handlers.GetMemberSchedule(db))
			group.PUT("/schedule/:userId", handlers.UpdateMemberSchedule(db))
			group.GET("/schedule/:userId/pending", handlers.ListMemberPendingScheduleChanges(db))
			group.DELETE("/schedule/:userId/pending/:changeId", handlers.CancelMemberPendingScheduleChange(db))

			// Content moderation - group admin or site admin can view deleted content
			group.GET("/deleted-comments", handlers.GetDeletedComments(db))
			group.GET("/deleted-images", handlers.GetDeletedImages(db))

			// Group announcements - group admin or site admin can create announcements for their group
			group.POST("/announcements", handlers.CreateGroupAnnouncement(db, emailService, groupMeService))
		}

		// Group admin or site admin animal management routes
		// These routes check for site admin OR group admin access within the handlers
		groupAdminAnimals := protected.Group("/groups/:id/animals")
		{
			groupAdminAnimals.POST("", handlers.CreateAnimal(db, emailService, embedder))
			groupAdminAnimals.PUT("/:animalId", handlers.UpdateAnimal(db, emailService, embedder))
			groupAdminAnimals.DELETE("/:animalId", handlers.DeleteAnimal(db))
			// Tag assignment for animals
			groupAdminAnimals.POST("/:animalId/tags", handlers.AssignTagsToAnimal(db))
			// Protocol document management
			groupAdminAnimals.POST("/:animalId/protocol-document", handlers.UploadAnimalProtocolDocument(db, storageProvider))
			groupAdminAnimals.DELETE("/:animalId/protocol-document", handlers.DeleteAnimalProtocolDocument(db, storageProvider))
			// Animal script link management
			groupAdminAnimals.PUT("/:animalId/scripts", handlers.SetAnimalScripts(db))
		}

		// Group admin or site admin protocol management routes
		// These routes check for site admin OR group admin access within the handlers
		groupAdminProtocols := protected.Group("/groups/:id/protocols")
		{
			groupAdminProtocols.POST("/upload-image", handlers.UploadProtocolImage(db, storageProvider))
			groupAdminProtocols.POST("", handlers.CreateProtocol(db))
			groupAdminProtocols.PUT("/:protocolId", handlers.UpdateProtocol(db))
			groupAdminProtocols.DELETE("/:protocolId", handlers.DeleteProtocol(db))
		}

		// Group admin or site admin script management routes
		groupAdminScripts := protected.Group("/groups/:id/scripts")
		{
			// Like documents, scripts can be up to 20 MB.
			groupAdminScripts.POST("", middleware.MaxRequestBodySize(25*1024*1024), handlers.CreateScript(db, storageProvider))
			groupAdminScripts.PUT("/:scriptId", middleware.MaxRequestBodySize(25*1024*1024), handlers.UpdateScript(db, storageProvider))
			groupAdminScripts.DELETE("/:scriptId", handlers.DeleteScript(db, storageProvider))
		}

		// Group admin or site admin document management routes
		groupAdminDocuments := protected.Group("/groups/:id/documents")
		{
			// Document uploads can be up to 20 MB; raise the body limit for this route only.
			groupAdminDocuments.POST("", middleware.MaxRequestBodySize(25*1024*1024), handlers.UploadGroupDocument(db, storageProvider, converter))
			groupAdminDocuments.DELETE("/:docId", handlers.DeleteGroupDocument(db, storageProvider))
		}

		// Group document file serving (authenticated, group membership checked inside handler)
		protected.GET("/group-documents/:uuid", handlers.ServeGroupDocument(db, storageProvider))

		// Script file serving (authenticated, group membership checked inside handler)
		protected.GET("/script-files/:uuid", handlers.ServeScriptFile(db, storageProvider))

		// Bulk animal management routes accessible to group admins and site admins
		// Authorization is checked within the handlers
		protected.GET("/bulk-animals", handlers.GetAllAnimals(db))
		protected.POST("/bulk-animals/bulk-update", handlers.BulkUpdateAnimals(db))
	}

	// MCP server, so Claude can read the portal as a signed-in user. A pilot:
	// 404 unless the LaunchDarkly flag mcp-pilot is on (see docs/MCP.md).
	if mcpServer, err := mcpserver.New(db, flags, authRateLimiter, mcpserver.BaseURL()); err != nil {
		logger.Error("MCP server not started; check FRONTEND_URL", err)
	} else {
		mcpServer.RegisterRoutes(router, middleware.AuthRequired(db), spaShell(indexBytes))
	}

	registerFrontendRoutes(router, distFS, indexBytes, assetsSubFS)

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	// ReadHeaderTimeout protects against slow-header attacks without imposing a
	// body-read deadline. ReadTimeout (which covers the entire request including
	// the body) is intentionally omitted: a 200 MB video upload over a mobile
	// connection can easily exceed any reasonable global limit, and the per-route
	// MaxRequestBodySize middleware already bounds the payload size.
	// WriteTimeout covers the response-write phase and is raised to 120 s for
	// the LibreOffice conversion path.
	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           router,
		ReadHeaderTimeout: 30 * time.Second,
		WriteTimeout:      120 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	// Start server in a goroutine
	go func() {
		logger.WithFields(map[string]interface{}{
			"port": port,
			"env":  os.Getenv("ENV"),
		}).Info("Server starting")
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			logger.Fatal("Failed to start server", err)
		}
	}()

	// Wait for interrupt signal to gracefully shutdown the server
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit
	logger.Info("Shutting down server...")

	// Stop accepting new connections first. The background-sweep stop funcs
	// below can each block for up to their sweep's stop timeout (10s)
	// draining an in-flight tick — running them before
	// srv.Shutdown would leave the server still accepting new requests for
	// that entire window after SIGTERM/SIGINT, delaying the graceful
	// shutdown clients are waiting on.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := srv.Shutdown(ctx); err != nil {
		// A request, such as a large upload, outlasted the timeout. Cut it off
		// and carry on: the work waited for below was promised to users whose
		// requests have been answered.
		logger.Error("Requests were still running at shutdown", err)
		_ = srv.Close()
	}

	// Stop the background sweeps concurrently. Each stop func signals its
	// loop and then waits up to its own bound (10s) for an in-flight tick, so
	// calling them one after another would add those waits together and
	// push shutdown past Container Apps' 30s termination grace period. In
	// parallel the total stays at the longest single wait.
	var stopSweeps sync.WaitGroup
	for _, stop := range []func(){stopEmbeddingSweep, stopCoverageDigestSweep, stopWeeklyCoverageReminder, stopPendingScheduleSweep, stopRateLimitSweep} {
		stopSweeps.Go(stop)
	}
	stopSweeps.Wait()

	// srv.Shutdown only waits for in-flight HTTP handlers, not the detached
	// write-path embed goroutines those handlers spawn (see embedAsync in
	// internal/handlers/search_embed.go). Drain them here, before the
	// deferred sqlDB.Close() above runs, so a goroutine started by a request
	// that returned just before shutdown can't race PersistEmbedding against
	// an already-closed *sql.DB.
	//
	// Coverage announcements that ReopenCoverageRequest and
	// SendCoverageReminder detached from their request are tracked the same
	// way, and must finish before the deferred sqlDB.Close() above: their
	// rows are already stamped as announced, so a send cut short by a
	// closed pool is lost for good. The same goes for password reset emails,
	// which RequestPasswordReset sends after answering.
	//
	// These also wait concurrently, for the reason given above.
	var drains sync.WaitGroup
	for _, wait := range []func(){handlers.WaitForPendingEmbeds, handlers.WaitForPendingCoverageNotifications, handlers.WaitForPendingPasswordResets} {
		drains.Go(wait)
	}
	drains.Wait()

	logger.Info("Server exited gracefully")
}

// registerCoreMiddleware wires up an outer safety-net recovery, otelgin, and
// a second gin.Recovery() in the order required for panics to be recorded as
// errored spans: otelgin must be registered before the inner gin.Recovery()
// so that when Recovery catches a panic and writes a 500 response, otelgin's
// post-c.Next() code (which reads c.Writer.Status() to mark the span as
// errored) still runs normally instead of being skipped by an unrecovered
// panic unwinding through its frame.
//
// The outer gin.Recovery() exists because the inner one's defer only guards
// code that runs inside its own c.Next() call — that covers handlers and
// otelgin's post-c.Next() bookkeeping, but not otelgin's own pre-c.Next()
// code, which runs before the inner Recovery is ever entered. A panic there
// would otherwise escape past gin entirely instead of yielding a clean 500.
// It has no span to mark (otelgin hasn't started one yet at that point), so
// it's a backstop, not a replacement for the inner one.
//
// This is factored out of main() specifically so that
// TestOtelginBeforeRecovery_MarksPanicSpanAsErrored (middleware_order_test.go)
// exercises the exact same code path main() uses, rather than a copy of it —
// a future reorder here is caught by that test instead of only by this
// comment.
func registerCoreMiddleware(router *gin.Engine, serviceName string) {
	router.Use(gin.Recovery())
	router.Use(otelgin.Middleware(serviceName, otelgin.WithGinMetricAttributeFn(unmatchedRouteMetricAttrs)))
	router.Use(gin.Recovery())
}

// envPositiveInt returns the env var key as a positive int, or def when it
// is unset or not a positive integer.
func envPositiveInt(key string, def int) int {
	if v := os.Getenv(key); v != "" {
		if parsed, err := strconv.Atoi(v); err == nil && parsed > 0 {
			return parsed
		}
	}
	return def
}
