package main

import (
	"log"
	"os"
	"strings"

	"github.com/HankGuo/open-meetup/internal/meetup"
	"github.com/pocketbase/pocketbase"
	"github.com/spf13/cobra"
)

func main() {
	cfg := meetup.DefaultConfigFromEnv()

	app := pocketbase.NewWithConfig(pocketbase.Config{
		DefaultDataDir: defaultDataDir(),
	})

	var hostPasswordFlag string
	app.RootCmd.PersistentFlags().StringVar(
		&hostPasswordFlag,
		"host-password",
		"",
		"Host authorization password for creating a room (overrides HOST_PASSWORD)",
	)

	prevPreRun := app.RootCmd.PersistentPreRunE
	app.RootCmd.PersistentPreRunE = func(cmd *cobra.Command, args []string) error {
		if prevPreRun != nil {
			if err := prevPreRun(cmd, args); err != nil {
				return err
			}
		}
		if trimmed := strings.TrimSpace(hostPasswordFlag); trimmed != "" {
			cfg.HostPassword = trimmed
			cfg.IsHostPasswordDefault = false
		}
		return nil
	}

	meetup.Attach(app, &cfg, embeddedFrontendFS())

	if err := app.Start(); err != nil {
		log.Fatal(err)
	}
}

func defaultDataDir() string {
	if custom := strings.TrimSpace(os.Getenv("OPEN_MEETUP_DATA_DIR")); custom != "" {
		return custom
	}
	return "./pb_data"
}
