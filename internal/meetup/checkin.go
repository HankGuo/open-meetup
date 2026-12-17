package meetup

const MaxCheckInRounds = 20

func IsCheckInChoice(choice string) bool {
	return choice == "ready" || choice == "moreTime" || choice == "help"
}

func GetOpenCheckIn(room *Room) *CheckInRound {
	if room == nil || len(room.CheckIns) == 0 {
		return nil
	}
	last := &room.CheckIns[len(room.CheckIns)-1]
	if last.Open {
		return last
	}
	return nil
}
