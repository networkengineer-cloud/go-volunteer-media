# Email Configuration Guide

This guide explains how to configure email functionality in the Haws Volunteers application.

## Overview

The application uses a provider-based email system that supports multiple email backends:

- **Resend** (Recommended) - Modern email API with excellent developer experience
- **SMTP** (Legacy) - Traditional SMTP for services like Gmail, SendGrid, Mailgun, etc.

**⚠️ Domain Flexibility:** The email system is fully flexible and works with **any domain you control**. All domains are configured via environment variables, so you can use your organization's domain (e.g., `notifications.myhaws.org`, `noreply@yourdomain.com`, etc.) without any code changes.

## Quick Start

### Using Resend (Recommended)

1. **Sign up for Resend**
   - Visit [resend.com](https://resend.com) and create an account
   - Free tier includes: 100 emails/day, 3,000 emails/month

2. **Get your API key**
   - Go to your Resend dashboard
   - Navigate to API Keys
   - Create a new API key

3. **Configure environment variables**
   ```env
   EMAIL_PROVIDER=resend
   RESEND_API_KEY=re_your_api_key_here
   RESEND_FROM_EMAIL=noreply@notifications.myhaws.org  # Use YOUR verified domain
   RESEND_FROM_NAME=Haws Volunteers
   FRONTEND_URL=http://localhost:5173
   ```

4. **Domain verification** (for production)
   - Add your domain in Resend dashboard (e.g., `notifications.myhaws.org`)
   - Verify DNS records (SPF, DKIM, DMARC)
   - Use your verified domain in `RESEND_FROM_EMAIL`
   - **Note:** You can use any domain you control - the system is completely flexible

### Using SMTP (Gmail Example)

1. **Enable 2-Factor Authentication on Gmail**
   - Go to Google Account settings
   - Security → 2-Step Verification

2. **Generate App Password**
   - Google Account → Security → App passwords
   - Generate a new app password for "Mail"
   - Copy the 16-character password

3. **Configure environment variables**
   ```env
   EMAIL_PROVIDER=smtp
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=587
   SMTP_USERNAME=your-email@gmail.com
   SMTP_PASSWORD=your-16-char-app-password
   SMTP_FROM_EMAIL=your-email@gmail.com
   SMTP_FROM_NAME=Haws Volunteers
   FRONTEND_URL=http://localhost:5173
   ```

## Environment Variables

### Email Enable/Disable
```env
EMAIL_ENABLED=true  # Set to "false" or "0" to disable email
```
By default, email is enabled. Set `EMAIL_ENABLED=false` or `EMAIL_ENABLED=0` to completely disable email functionality. This is useful for development and testing environments where you don't want to send actual emails.

### Schedule Tab Emails (Beta)
```env
SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED=true  # Set to "true" or "1" to enable
```
Coverage-request and claim emails from the Schedule tab are opt-in and default to disabled, independent of `EMAIL_ENABLED`. Leave unset until you're ready to enable Schedule emails broadly.

Coverage-request emails are sent by a background digest rather than at the moment of creation. A volunteer flagging several shifts is announced once, after they stop adding for a few minutes - so a run of consecutive shifts produces one email, not one per shift. A burst is always announced within about 16 minutes of its first shift (a 15-minute cap plus up to one sweep tick), even if the volunteer keeps adding. Three things still send immediately and bypass the digest: claim emails, handing a shift back with "Request coverage" on a covered shift, and the admin "Send reminder" button.

With `WEEKLY_COVERAGE_REMINDER_ENABLED=true`, every Sunday afternoon each group that has opted in is emailed a reminder listing the coverage requests still open for the coming Monday through Sunday. Groups opt in individually: a site admin checks "Send weekly coverage reminder email" when editing the group in Manage Groups (shown once scheduling is enabled). It is off by default. Groups with nothing open that week get no email. A request filed within the last few minutes, still waiting on its own coverage-request email, is left out of the weekly list so it isn't announced twice; a request filed after the Sunday send gets only its normal email. It goes to members who have email notifications turned on, is gated by this same flag, and is sent once per group per week even with several replicas running. If the server is down at the send time, it goes out when the server comes back, as long as it is still Sunday.

```env
WEEKLY_COVERAGE_REMINDER_ENABLED=true  # "true" or "1" to enable; off when unset
SHELTER_TIMEZONE=America/Chicago     # seeds the shelter_timezone site setting on first start (default America/Chicago); change it later in Admin -> Site Settings
WEEKLY_COVERAGE_REMINDER_HOUR=17     # local hour on Sunday to send, 0-23 (default 17, i.e. 5 PM)
```

Between the weekly reminders, a group admin can re-notify the group about every currently-open request with the "Send reminder" button on the Needs Coverage list, which sends immediately and is gated by this same flag.

### Provider Selection
```env
EMAIL_PROVIDER=resend  # or "smtp"
```
Defaults to `smtp` if not set (for backwards compatibility).

### Resend Configuration
```env
RESEND_API_KEY=re_xxxxxxxxxxxx                      # Required: Your Resend API key
RESEND_FROM_EMAIL=noreply@notifications.myhaws.org  # Required: Verified sender email (use YOUR domain)
RESEND_FROM_NAME=Haws Volunteers                    # Optional: Sender display name
RESEND_API_URL=https://api.resend.com/emails        # Optional: Override for testing (uses default if omitted)
```

**Domain Flexibility:** You can use **any domain** you own and have verified in Resend. Examples:
- `noreply@notifications.myhaws.org`
- `alerts@yourdomain.com`
- `volunteers@example.org`

**Testing:** The `RESEND_API_URL` can be overridden to point to a mock server for testing purposes.

### SMTP Configuration
```env
SMTP_HOST=smtp.example.com                      # Required: SMTP server hostname
SMTP_PORT=587                                    # Required: Port (587 for TLS, 465 for SSL)
SMTP_USERNAME=user@example.com                  # Required: SMTP username
SMTP_PASSWORD=your-password                     # Required: SMTP password
SMTP_FROM_EMAIL=noreply@notifications.myhaws.org # Required: From email (use YOUR domain)
SMTP_FROM_NAME=Haws Volunteers                  # Optional: Sender display name
```

**Domain Flexibility:** SMTP works with any email address/domain you have access to. No hardcoded restrictions.

### Frontend URL
```env
FRONTEND_URL=http://localhost:5173      # Required: For password reset links
```
This URL is used in password reset emails to generate the reset link.

## Features Using Email

### 1. Password Reset
- Users can request password reset from login page
- System sends email with secure reset token
- Token expires after 1 hour
- Reset link format: `{FRONTEND_URL}/reset-password?token={token}`

### 2. Announcement Notifications
- Admins can send announcements to all users or specific groups
- Users opt-in/out via email preferences
- Emails include formatted HTML content
- Option to send via email, GroupMe, or both

### 3. Email Preferences
- Users can enable/disable email notifications
- Settings accessible via user profile
- API endpoints: `GET /api/email-preferences`, `PUT /api/email-preferences`

## Testing Email Configuration

### Development Testing

1. **Check service configuration**
   ```bash
   # Start the backend
   go run cmd/api/main.go
   
   # Look for log message:
   # "Email service configured and ready" or
   # "Email service not configured - password reset and email notifications will be disabled"
   ```

2. **Test password reset**
   - Go to login page
   - Click "Forgot Password?"
   - Enter a valid user email
   - Check email inbox (or logs if using test mode)

3. **Test announcement emails**
   - Login as admin
   - Create an announcement with "Send Email" checked
   - Verify users with email notifications enabled receive the email

### Production Testing

1. **Verify domain** (Resend only)
   - Add domain in Resend dashboard
   - Configure DNS records (SPF, DKIM, DMARC)
   - Test with `noreply@yourdomain.com`

2. **Test deliverability**
   - Send test emails to multiple providers (Gmail, Outlook, Yahoo)
   - Check spam folders
   - Monitor Resend dashboard for delivery status

3. **Monitor logs**
   - Check for email send errors
   - Verify successful deliveries
   - Monitor rate limits

## Architecture

### Provider Interface
```go
type Provider interface {
    SendEmail(to, subject, htmlBody string) error
    IsConfigured() bool
    GetProviderName() string
}
```

### Service Implementation
```go
type Service struct {
    provider Provider
}

// Email templates built-in:
- SendPasswordResetEmail(to, username, resetToken string) error
- SendAnnouncementEmail(to, title, content string) error
```

### Provider Selection
```go
// Determined by EMAIL_PROVIDER environment variable
// Default: smtp (backwards compatible)
provider, err := email.NewProvider()
```

## Troubleshooting

### Issue: "Email service is not configured"
**Solution:** 
- Check that environment variables are set correctly
- For Resend: Verify `RESEND_API_KEY` and `RESEND_FROM_EMAIL`
- For SMTP: Verify all SMTP_* variables are set

### Issue: Emails not being delivered
**Solutions:**
- **Resend:**
  - Check API key is valid
  - Verify domain in Resend dashboard (e.g., `notifications.myhaws.org`)
  - Check Resend logs for errors
  - Ensure sender email uses YOUR verified domain (the `RESEND_FROM_EMAIL` must match a domain you've verified)
  
- **SMTP:**
  - Verify SMTP credentials
  - Check firewall allows outbound connections on port 587/465
  - For Gmail: Ensure app password (not regular password)
  - Check SMTP server logs

### Issue: Password reset emails have wrong URL
**Solution:**
- Set `FRONTEND_URL` to your actual frontend URL
- Example production: `FRONTEND_URL=https://volunteers.example.com`
- Example development: `FRONTEND_URL=http://localhost:5173`

### Issue: Emails marked as spam
**Solutions:**
- Configure SPF, DKIM, and DMARC records (Resend helps with this)
- Use a verified domain (not Gmail for sending)
- Avoid spam trigger words in content
- Include unsubscribe link in emails
- Warm up new sending domain gradually

## Security Considerations

### API Keys and Passwords
- **Never commit secrets to git**
- Use environment variables only
- Rotate API keys regularly (especially after team member leaves)
- Use different API keys for dev/staging/production

### Email Content
- HTML is sanitized before sending
- User input is escaped to prevent XSS
- Newlines converted to `<br>` tags safely

### Rate Limiting
- Password reset requests are limited per email address + client IP
  (`AUTH_RATE_LIMIT_PER_MINUTE`, default 5/minute)
- Request reset, reset and setup password share one per-IP limit
  (`AUTH_RECOVERY_IP_RATE_LIMIT_PER_MINUTE`, default 5/minute, and
  `AUTH_RECOVERY_IP_RATE_LIMIT_PER_HOUR`, default 20/hour), so one client
  can't send reset emails to many addresses
- Limits are shared across replicas (counters are stored in Postgres)
- Prevents password reset email abuse

### Token Security
- Password reset tokens are cryptographically secure (32 bytes)
- Tokens are hashed before storing in database
- Tokens expire after 1 hour
- Used tokens are cleared after password reset

## Switching Providers

To switch from SMTP to Resend (or vice versa):

1. **Update environment variable**
   ```env
   EMAIL_PROVIDER=resend  # Change from smtp to resend
   ```

2. **Add new provider configuration**
   ```env
   # Add Resend config with YOUR domain
   RESEND_API_KEY=re_xxxxxxxxxxxx
   RESEND_FROM_EMAIL=noreply@notifications.myhaws.org  # Use your verified domain
   ```

3. **Restart application**
   ```bash
   # No code changes needed!
   go run cmd/api/main.go
   ```

4. **Verify new provider**
   - Check logs for "Email service configured and ready"
   - Test password reset flow
   - Send test announcement

## Cost Comparison

### Resend (Recommended)
- **Free Tier:** 100 emails/day, 3,000 emails/month
- **Pro:** $20/month for 50,000 emails
- **Pros:** Easy setup, great DX, built-in deliverability
- **Best for:** Most use cases, especially small-medium deployments

### SMTP via Gmail
- **Cost:** Free (with Gmail account)
- **Limits:** 500 emails/day
- **Pros:** No additional cost, easy to test
- **Cons:** Not recommended for production, delivery issues
- **Best for:** Development and testing only

### SMTP via SendGrid
- **Free Tier:** 100 emails/day
- **Essentials:** $15/month for 50,000 emails
- **Pros:** Reliable, established provider
- **Cons:** More complex setup than Resend
- **Best for:** Large deployments, complex requirements

## Additional Resources

- [Resend Documentation](https://resend.com/docs)
- [Gmail App Passwords Guide](https://support.google.com/accounts/answer/185833)
- [Email Deliverability Best Practices](https://www.validity.com/resource-center/email-deliverability-best-practices/)
- [SPF, DKIM, and DMARC Setup](https://www.cloudflare.com/learning/dns/dns-records/dns-spf-dkim-dmarc/)

## Support

If you encounter issues:
1. Check the troubleshooting section above
2. Review application logs for error messages
3. Test with a simple email provider (like Resend) first
4. Create an issue on GitHub with detailed error logs
