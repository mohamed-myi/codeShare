variable "project_id" {
  description = "GCP project ID that owns the deployment."
  type        = string
}

variable "region" {
  description = "GCP region for regional resources."
  type        = string
  default     = "us-central1"
}

variable "service_name" {
  description = "Cloud Run service name. Must be 49 characters or less."
  type        = string
  default     = "codeshare"

  validation {
    condition     = length(var.service_name) <= 49 && can(regex("^[a-z][a-z0-9-]*[a-z0-9]$", var.service_name))
    error_message = "service_name must be a valid Cloud Run service name."
  }
}

variable "runtime_service_account_id" {
  description = "Runtime service account ID. Must be 30 characters or less."
  type        = string
  default     = "codeshare-runtime"
}

variable "deployer_service_account_id" {
  description = "GitHub Actions deployer service account ID. Must be 30 characters or less."
  type        = string
  default     = "codeshare-deployer"
}

variable "github_workload_identity_pool_id" {
  description = "Workload Identity Pool ID for GitHub Actions."
  type        = string
  default     = "codeshare-github"
}

variable "github_workload_identity_provider_id" {
  description = "Workload Identity Pool Provider ID for this repository."
  type        = string
  default     = "github"
}

variable "environment" {
  description = "Deployment environment label."
  type        = string
  default     = "production"
}

variable "github_owner" {
  description = "GitHub owner or organization allowed to federate into GCP."
  type        = string
}

variable "github_repo" {
  description = "GitHub repository name allowed to federate into GCP."
  type        = string
}

variable "container_image" {
  description = "Initial image for Cloud Run. CD replaces this with a digest-pinned app image."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "enable_cloud_run_service" {
  description = "Creates the Cloud Run service and migration job when true."
  type        = bool
  default     = false
}

variable "allow_unauthenticated" {
  description = "Whether the Cloud Run service should be publicly invokable."
  type        = bool
  default     = true
}

variable "deletion_protection" {
  description = "Protect stateful and serving resources from accidental deletion."
  type        = bool
  default     = true
}

variable "artifact_repository_id" {
  description = "Artifact Registry repository ID for application images."
  type        = string
  default     = "codeshare"
}

variable "vpc_cidr" {
  description = "Direct VPC egress subnet range. Cloud Run requires /26 or larger."
  type        = string
  default     = "10.20.0.0/26"
}

variable "private_service_access_cidr_prefix" {
  description = "Prefix length for private service access allocation."
  type        = number
  default     = 20
}

variable "postgres_version" {
  description = "Cloud SQL PostgreSQL database version."
  type        = string
  default     = "POSTGRES_17"
}

variable "database_name" {
  description = "Application database name."
  type        = string
  default     = "codeshare"
}

variable "database_user" {
  description = "Application database user."
  type        = string
  default     = "codeshare_app"
}

variable "cloud_sql_tier" {
  description = "Cloud SQL machine tier. db-f1-micro is the smallest shared-core tier and allows 25 connections by default."
  type        = string
  default     = "db-f1-micro"

  validation {
    condition     = can(regex("^db-[a-z0-9-]+$", var.cloud_sql_tier))
    error_message = "cloud_sql_tier must be a Cloud SQL tier name such as db-f1-micro or db-custom-1-3840."
  }
}

variable "cloud_sql_edition" {
  description = "Cloud SQL edition. ENTERPRISE allows the shared-core and db-custom tiers; ENTERPRISE_PLUS requires db-perf-optimized or C4A tiers."
  type        = string
  default     = "ENTERPRISE"

  validation {
    condition     = contains(["ENTERPRISE", "ENTERPRISE_PLUS"], var.cloud_sql_edition)
    error_message = "cloud_sql_edition must be ENTERPRISE or ENTERPRISE_PLUS."
  }
}

variable "cloud_sql_availability_type" {
  description = "Cloud SQL availability type. ZONAL has no standby; REGIONAL adds a standby in a second zone for high availability."
  type        = string
  default     = "ZONAL"

  validation {
    condition     = contains(["ZONAL", "REGIONAL"], var.cloud_sql_availability_type)
    error_message = "cloud_sql_availability_type must be ZONAL or REGIONAL."
  }
}

variable "cloud_sql_disk_size_gb" {
  description = "Initial Cloud SQL disk size in GB."
  type        = number
  default     = 20
}

variable "redis_tier" {
  description = "Memorystore Redis tier. BASIC has no replica, so a node failure loses the data; STANDARD_HA adds a replica."
  type        = string
  default     = "BASIC"

  validation {
    condition     = contains(["BASIC", "STANDARD_HA"], var.redis_tier)
    error_message = "redis_tier must be BASIC or STANDARD_HA."
  }
}

variable "redis_memory_size_gb" {
  description = "Memorystore Redis memory size in GB."
  type        = number
  default     = 1

  validation {
    condition     = var.redis_memory_size_gb >= 1 && var.redis_memory_size_gb <= 300 && floor(var.redis_memory_size_gb) == var.redis_memory_size_gb
    error_message = "redis_memory_size_gb must be a whole number from 1 to 300."
  }
}

variable "redis_auth_enabled" {
  description = "Require the Memorystore AUTH string. Terraform writes it into the REDIS_URL secret."
  type        = bool
  default     = true
}

variable "redis_version" {
  description = "Memorystore Redis version."
  type        = string
  default     = "REDIS_7_0"
}

variable "min_instances" {
  description = "Minimum Cloud Run instances per revision. 0 lets the service scale to zero when idle; the next visitor then waits for a cold start."
  type        = number
  default     = 0

  validation {
    condition     = var.min_instances >= 0 && floor(var.min_instances) == var.min_instances
    error_message = "min_instances must be a whole number of 0 or more."
  }
}

variable "max_instances" {
  description = "Maximum Cloud Run instances per revision. Each instance opens up to pg_pool_max database connections."
  type        = number
  default     = 4

  validation {
    condition     = var.max_instances >= 1 && floor(var.max_instances) == var.max_instances && var.max_instances >= var.min_instances
    error_message = "max_instances must be a whole number of 1 or more and not less than min_instances."
  }
}

variable "container_cpu" {
  description = "Cloud Run CPU limit in whole vCPUs."
  type        = string
  default     = "1"

  validation {
    condition     = contains(["1", "2", "4", "6", "8"], var.container_cpu)
    error_message = "container_cpu must be one of 1, 2, 4, 6 or 8."
  }
}

variable "container_memory" {
  description = "Cloud Run memory limit, for example 512Mi or 1Gi."
  type        = string
  default     = "512Mi"

  validation {
    condition     = can(regex("^[1-9][0-9]*(Mi|Gi)$", var.container_memory))
    error_message = "container_memory must be a whole number followed by Mi or Gi, for example 512Mi."
  }
}

variable "cloud_run_concurrency" {
  description = "Maximum concurrent requests per Cloud Run instance. Each open WebSocket counts as one request."
  type        = number
  default     = 250

  validation {
    condition     = var.cloud_run_concurrency >= 1 && var.cloud_run_concurrency <= 1000 && floor(var.cloud_run_concurrency) == var.cloud_run_concurrency
    error_message = "cloud_run_concurrency must be a whole number from 1 to 1000."
  }
}

# db-f1-micro: 25 connections - 3 for superusers = 22. A rollout overlaps 2 revisions: 2 x 4 instances x 2 + 2 for the jobs = 18.
variable "pg_pool_max" {
  description = "PG_POOL_MAX: the most database connections each Cloud Run instance opens. A larger Cloud SQL tier allows a larger pool."
  type        = number
  default     = 2

  validation {
    condition     = var.pg_pool_max >= 1 && floor(var.pg_pool_max) == var.pg_pool_max
    error_message = "pg_pool_max must be a whole number of 1 or more."
  }
}

variable "app_version" {
  description = "APP_VERSION reported on /api/status. The deploy workflow sets it to the commit SHA of each image; keep it equal to the commit of container_image."
  type        = string
  default     = "unknown"

  validation {
    condition     = can(regex("^[A-Za-z0-9._-]{1,64}$", var.app_version))
    error_message = "app_version must be 1 to 64 letters, digits, dots, dashes or underscores."
  }
}

variable "allowed_origins" {
  description = "Additional cross-origin browser origins. Same-origin Cloud Run traffic is allowed by the app."
  type        = list(string)
  default     = []
}

variable "judge0_api_url" {
  description = "Judge0 API base URL."
  type        = string
  default     = "https://judge0-ce.p.rapidapi.com"
}

variable "judge0_daily_limit" {
  description = "Daily Judge0 execution limit."
  type        = number
  default     = 100
}

variable "judge0_api_key_secret_version" {
  description = "Secret Manager version for the Judge0 API key."
  type        = string
  default     = "latest"
}

variable "enable_groq_api_key_secret" {
  description = "Inject GROQ_API_KEY from Secret Manager."
  type        = bool
  default     = false
}

variable "groq_api_key_secret_version" {
  description = "Secret Manager version for GROQ_API_KEY."
  type        = string
  default     = "latest"
}

variable "enable_private_access" {
  description = "Enable private access mode in the app."
  type        = bool
  default     = false
}

variable "access_session_secret_version" {
  description = "Secret Manager version for ACCESS_SESSION_SECRET."
  type        = string
  default     = "latest"
}

variable "enable_openai_api_key_secret" {
  description = "Inject OPENAI_API_KEY from Secret Manager. The AI interviewer is off without it. Add a secret version first."
  type        = bool
  default     = false
}

variable "openai_api_key_secret_version" {
  description = "Secret Manager version for OPENAI_API_KEY."
  type        = string
  default     = "latest"
}

variable "enable_metrics_auth_token_secret" {
  description = "Inject METRICS_AUTH_TOKEN from Secret Manager. /metrics answers 404 without it. Add a secret version first."
  type        = bool
  default     = false
}

variable "metrics_auth_token_secret_version" {
  description = "Secret Manager version for METRICS_AUTH_TOKEN."
  type        = string
  default     = "latest"
}
